/**
 * Vault-aware operations shared by the CLI commands and its local MCP server
 * (`tinkernote mcp`): decrypt on
 * read, encrypt on write, and local search for an encrypted vault. A plaintext
 * vault (`GET /api/vault` -> 404) is passed through untouched.
 *
 * A {@link VaultSession} is bound to one {@link TinkerClient} (one credential)
 * and memoizes the vault record. The CLI, including `tinkernote mcp`, makes one
 * per process. Decryption always happens on the user's machine; the server only
 * ever sees envelopes.
 */
import crypto from 'node:crypto'
import { TinkerApiError, TinkerConfigError, type TinkerClient, type TreeNode, type VaultResult, type SyncCodec, type SearchMatch, type SearchResult } from './api.js'
import { isEnvelope, decryptEnvelope, encryptEnvelope, decodeEnvelopeId, CliCryptoError, type DeviceWrap } from './crypto.js'

/** Same shape as the server's `GET /api/search` result, so local and server search are interchangeable. */
export type SearchMatchLine = SearchMatch
export type LocalSearchResult = SearchResult

/** Flattens the file tree to `.md` leaf paths, matching `lib/fileSystem.ts#buildFileTree`'s scope. */
export function flattenMdPaths(nodes: TreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'file' && n.path.endsWith('.md')) out.push(n.path)
    if (n.children) out.push(...flattenMdPaths(n.children))
  }
  return out
}

/** True for the server's `409 vault-encrypted` (search refuses to grep ciphertext); a server that predates the code still counts. */
function isVaultEncrypted(err: TinkerApiError): boolean {
  const code = (err.body as { error?: unknown } | undefined)?.error
  return code === undefined || code === 'vault-encrypted'
}

export class VaultSession {
  private vault: Promise<VaultResult | null> | undefined

  constructor(readonly client: TinkerClient) {}

  /**
   * Memoized for the life of the session, so it never goes stale mid-run. The
   * in-flight promise is cached, so concurrent callers share one request; a
   * failure is not cached, so the next call retries.
   */
  getVault(): Promise<VaultResult | null> {
    if (!this.vault) {
      this.vault = this.client.getVault().catch((err) => {
        if (err instanceof TinkerApiError && err.status === 404) return null
        this.vault = undefined
        throw err
      })
    }
    return this.vault
  }

  /** Resolves this key's device wrap for the current vault, or throws a clear, actionable error. */
  private async requireDeviceCredential(vault: VaultResult): Promise<{ wrap: DeviceWrap; devicePrivateKey: Buffer }> {
    const cfg = this.client.config
    if (!cfg.x25519PrivateKey) {
      throw new TinkerConfigError(
        'This API key predates vault-decryption support. Regenerate it in Settings → API Keys ' +
          '(with the vault unlocked), then run `tinkernote auth` again with the new key.'
      )
    }
    const wrap = vault.wraps.devices[cfg.keyId]
    if (!wrap) {
      throw new TinkerConfigError(
        'This key has no wrap for this vault — it was revoked, or the vault was rotated since this key ' +
          'was minted. Regenerate the key in Settings → API Keys.'
      )
    }
    return { wrap, devicePrivateKey: cfg.x25519PrivateKey }
  }

  /** Decrypts `content` when it's an envelope; returns it unchanged for a plaintext vault. */
  async decryptIfNeeded(content: string): Promise<string> {
    if (!isEnvelope(content)) return content
    const vault = await this.getVault()
    if (!vault) return content // shouldn't happen (an envelope implies a vault), but never corrupt-return
    const { wrap, devicePrivateKey } = await this.requireDeviceCredential(vault)
    try {
      return decryptEnvelope(content, devicePrivateKey, wrap)
    } catch (err) {
      if (err instanceof CliCryptoError) throw new TinkerConfigError(`Failed to decrypt — ${err.message}`)
      throw err
    }
  }

  /**
   * Encrypts `plaintext` for `notePath` when the vault is encrypted; returns
   * it unchanged for a plaintext vault. Reuses the note's existing envelope id
   * when overwriting (read first — there is no session to remember it across
   * invocations, unlike the browser's `lib/crypto/recordIds.ts`), or mints a
   * fresh one for a new note. Also reports whether the note already existed, so
   * the caller can skip `write()`'s own POST-then-409-fallback probe.
   */
  async encryptIfNeeded(plaintext: string, notePath: string): Promise<{ content: string; exists: boolean }> {
    const vault = await this.getVault()
    if (!vault) return { content: plaintext, exists: false }
    const { wrap, devicePrivateKey } = await this.requireDeviceCredential(vault)

    let id: string
    let exists: boolean
    try {
      const existing = await this.client.read(notePath)
      exists = true
      id = isEnvelope(existing.content) ? decodeEnvelopeId(existing.content) : crypto.randomUUID()
    } catch (err) {
      if (err instanceof TinkerApiError && err.status === 404) {
        exists = false
        id = crypto.randomUUID()
      } else {
        throw err
      }
    }

    const content = encryptEnvelope(plaintext, devicePrivateKey, wrap, id, vault.gen)
    return { content, exists }
  }

  /** Reads a note and returns its decrypted content plus the raw API result. */
  async readNote(notePath: string) {
    const data = await this.client.read(notePath)
    const content = await this.decryptIfNeeded(data.content ?? '')
    return { data, content }
  }

  /** Encrypts if needed, then creates-or-updates the note. */
  async writeNote(notePath: string, plaintext: string, opts: { forceUpdate?: boolean } = {}) {
    const { content, exists } = await this.encryptIfNeeded(plaintext, notePath)
    return this.client.write(notePath, content, { forceUpdate: !!opts.forceUpdate || exists })
  }

  /**
   * Local fallback for an encrypted vault, where `GET /api/search` 409s (the
   * server can't grep ciphertext). Fetches the tree, decrypts each note, and
   * matches line-by-line — mirroring `lib/noteCache.ts#searchNotes` (case-
   * insensitive substring per line, plus a filename match when no line matches)
   * so the CLI, its MCP tools and the browser's local search agree.
   */
  async localSearch(q: string): Promise<LocalSearchResult> {
    // Surface a key that can't decrypt this vault up front: the per-note loop
    // below skips failures, which would otherwise turn it into "no matches".
    const vault = await this.getVault()
    if (vault) await this.requireDeviceCredential(vault)

    const tree = await this.client.listTree()
    const paths = flattenMdPaths(tree.tree ?? [])
    const lowerQuery = q.toLowerCase()
    const results: LocalSearchResult['results'] = []

    for (const p of paths) {
      let content: string
      try {
        content = (await this.readNote(p)).content
      } catch {
        continue // a note that vanished or failed to decrypt is skipped, not fatal to the whole search
      }

      const matches: SearchMatchLine[] = []
      content.split('\n').forEach((line, i) => {
        if (line.toLowerCase().includes(lowerQuery)) matches.push({ line: i + 1, text: line.trim() })
      })
      const name = p.split('/').pop() ?? p
      if (name.toLowerCase().includes(lowerQuery) && matches.length === 0) {
        matches.push({ line: 0, text: p })
      }
      if (matches.length > 0) results.push({ path: p, matches })
    }
    return { results }
  }

  /** Server search, falling back to {@link localSearch} when the vault is encrypted (409 vault-encrypted). */
  async search(q: string): Promise<LocalSearchResult> {
    try {
      return await this.client.search(q)
    } catch (err) {
      if (err instanceof TinkerApiError && err.status === 409 && isVaultEncrypted(err)) return this.localSearch(q)
      throw err
    }
  }

  /** {@link SyncCodec} for `sync`: passes plaintext through unchanged for a plaintext vault. */
  get syncCodec(): SyncCodec {
    return {
      decrypt: (content) => this.decryptIfNeeded(content),
      encrypt: async (plaintext, remotePath) => (await this.encryptIfNeeded(plaintext, remotePath)).content,
    }
  }
}
