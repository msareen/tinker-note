#!/usr/bin/env node
/**
 * Generates `api-doc.md` from the JSDoc comments in `tinker-api.ts` and
 * `tinker-note-cli.ts`, then copies the result into `dist/` so it ships alongside
 * the built package. Run via `npm run docs` (also wired into `npm run build`).
 *
 * Every documented declaration must carry an explicit `@public` or `@private`
 * JSDoc tag (see CONTRIBUTING notes in the source files) — this script does
 * not guess visibility from `export` alone, so a missing tag is treated as
 * undocumented and reported as a warning rather than silently misclassified.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// TypeScript 7 has no compiler API; Microsoft's compatibility package provides the TypeScript 6 one.
import ts from '@typescript/typescript6'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_MD = path.join(ROOT, 'api-doc.md')
const DIST_DIR = path.join(ROOT, 'dist')
const DIST_MD = path.join(DIST_DIR, 'api-doc.md')

// `src` is read for JSDoc; `label` is the heading readers see. The API's source lives in the
// repo's shared connected-lib/ (bundled into this package), but npm readers know it as tinker-api.ts.
const SOURCE_FILES = [
  { src: '../connected-lib/src/api.ts', label: 'tinker-api.ts' },
  { src: 'tinker-note-cli.ts', label: 'tinker-note-cli.ts' },
]

/** @typedef {{
 *   name: string,
 *   kind: string,
 *   visibility: 'public' | 'private' | null,
 *   signature: string,
 *   description: string,
 *   params: Array<{ name: string, text: string }>,
 *   returns: string,
 *   throws: string,
 *   examples: string[],
 * }} DocEntry
 */

function textOf(comment) {
  if (comment === undefined) return ''
  return ts.getTextOfJSDocComment(comment) ?? ''
}

/** Strips a conventional leading `- ` from an `@param` tag's comment text (the tag name already separates it). */
function paramText(comment) {
  return textOf(comment).replace(/^-\s*/, '')
}

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true })

/**
 * Renders a clean, comment-free, body-free signature for a declaration using
 * the TS printer — interfaces/classes print their full member list; function
 * declarations print as a bodyless ambient-style signature.
 */
function signatureOf(node, sourceFile) {
  if (ts.isFunctionDeclaration(node)) {
    const bodyless = ts.factory.updateFunctionDeclaration(
      node,
      node.modifiers,
      node.asteriskToken,
      node.name,
      node.typeParameters,
      node.parameters,
      node.type,
      undefined
    )
    return printer.printNode(ts.EmitHint.Unspecified, bodyless, sourceFile)
  }
  if (ts.isMethodSignature(node)) {
    return printer.printNode(ts.EmitHint.Unspecified, node, sourceFile).replace(/;$/, '')
  }
  if (ts.isClassDeclaration(node)) {
    const bodylessMembers = node.members.map((m) => {
      if (ts.isConstructorDeclaration(m)) {
        return ts.factory.updateConstructorDeclaration(m, m.modifiers, m.parameters, undefined)
      }
      if (ts.isMethodDeclaration(m)) {
        return ts.factory.updateMethodDeclaration(
          m,
          m.modifiers,
          m.asteriskToken,
          m.name,
          m.questionToken,
          m.typeParameters,
          m.parameters,
          m.type,
          undefined
        )
      }
      return m
    })
    const bodyless = ts.factory.updateClassDeclaration(
      node,
      node.modifiers,
      node.name,
      node.typeParameters,
      node.heritageClauses,
      bodylessMembers
    )
    return printer.printNode(ts.EmitHint.Unspecified, bodyless, sourceFile)
  }
  return printer.printNode(ts.EmitHint.Unspecified, node, sourceFile)
}

/**
 * Pulls the structured JSDoc off a node into a {@link DocEntry}-shaped partial, or null if
 * undocumented. `inheritedVisibility` is used for interface members, which take their
 * containing interface's @public/@private tag unless they carry their own.
 */
function extractDoc(node, name, kind, sourceFile, inheritedVisibility = null) {
  const jsDoc = node.jsDoc
  if (!jsDoc || jsDoc.length === 0) return null
  const doc = jsDoc[jsDoc.length - 1]

  let visibility = inheritedVisibility
  const params = []
  let returns = ''
  let throws = ''
  const examples = []

  for (const tag of doc.tags ?? []) {
    const tagName = tag.tagName.text
    if (tagName === 'public') visibility = 'public'
    else if (tagName === 'private') visibility = 'private'
    else if (tagName === 'param') {
      params.push({ name: tag.name ? tag.name.getText() : '', text: paramText(tag.comment) })
    } else if (tagName === 'returns' || tagName === 'return') {
      returns = textOf(tag.comment)
    } else if (tagName === 'throws') {
      throws = textOf(tag.comment)
    } else if (tagName === 'example') {
      examples.push(textOf(tag.comment))
    }
  }

  return {
    name,
    kind,
    visibility,
    signature: signatureOf(node, sourceFile),
    description: textOf(doc.comment),
    params,
    returns,
    throws,
    examples,
  }
}

/** Recursively walks a source file collecting every JSDoc-annotated declaration. */
function collectEntries(sourceFile) {
  /** @type {DocEntry[]} */
  const entries = []

  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const e = extractDoc(node, node.name.text, 'function', sourceFile)
      if (e) entries.push(e)
    } else if (ts.isClassDeclaration(node) && node.name) {
      const e = extractDoc(node, node.name.text, 'class', sourceFile)
      if (e) entries.push(e)
    } else if (ts.isInterfaceDeclaration(node)) {
      const e = extractDoc(node, node.name.text, 'interface', sourceFile)
      if (e) entries.push(e)
      const containerVisibility = e ? e.visibility : null
      for (const member of node.members) {
        if (ts.isMethodSignature(member) && member.name) {
          const memberEntry = extractDoc(
            member,
            `${node.name.text}.${member.name.getText()}`,
            'method',
            sourceFile,
            containerVisibility
          )
          if (memberEntry) entries.push(memberEntry)
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return entries
}

function renderEntry(entry) {
  const lines = []
  lines.push(`#### \`${entry.name}\`${entry.kind === 'interface' || entry.kind === 'class' ? ` (${entry.kind})` : ''}`)
  lines.push('')
  lines.push('```ts')
  lines.push(entry.signature)
  lines.push('```')
  lines.push('')
  if (entry.description) {
    lines.push(entry.description)
    lines.push('')
  }
  if (entry.params.length) {
    lines.push('**Parameters:**')
    lines.push('')
    for (const p of entry.params) {
      lines.push(`- \`${p.name}\`${p.text ? ` — ${p.text}` : ''}`)
    }
    lines.push('')
  }
  if (entry.returns) {
    lines.push(`**Returns:** ${entry.returns}`)
    lines.push('')
  }
  if (entry.throws) {
    lines.push(`**Throws:** ${entry.throws}`)
    lines.push('')
  }
  for (const example of entry.examples) {
    lines.push('**Example:**')
    lines.push('')
    lines.push(example)
    lines.push('')
  }
  return lines.join('\n')
}

function renderFileSection(fileName, entries) {
  const lines = [`## ${fileName}`, '']
  const publicEntries = entries.filter((e) => e.visibility === 'public')
  const undocumented = entries.filter((e) => e.visibility === null)

  for (const e of publicEntries) lines.push(renderEntry(e), '')
  if (undocumented.length) {
    for (const e of undocumented) {
      process.stderr.write(
        `warning: ${fileName}: '${e.name}' has a JSDoc comment but no @public/@private tag — skipped\n`
      )
    }
  }
  return lines.join('\n')
}

function main() {
  const header =
    `# tinkernote API reference\n\n` +
    `Generated from JSDoc comments in \`tinker-api.ts\` and \`tinker-note-cli.ts\` by ` +
    `\`scripts/generate-api-docs.mjs\` (\`npm run docs\`). Do not edit by hand — re-run the ` +
    `script after changing the source JSDoc.\n\n` +
    `This is the public, supported surface only — internal helpers are omitted.\n\n` +
    `\`tinker-api.ts\` is the programmatic entry point (\`@msareen/tinker-note-cli/api\`). ` +
    `\`tinker-note-cli.ts\` has no module exports — its entries document the CLI's command ` +
    `handlers (one per subcommand), not importable functions.\n`

  const sections = []
  for (const { src, label } of SOURCE_FILES) {
    const filePath = path.join(ROOT, src)
    const sourceText = fs.readFileSync(filePath, 'utf-8')
    const sourceFile = ts.createSourceFile(label, sourceText, ts.ScriptTarget.ES2022, true)
    const entries = collectEntries(sourceFile)
    sections.push(renderFileSection(label, entries))
  }

  const markdown = header + '\n' + sections.join('\n---\n\n') + '\n'

  fs.writeFileSync(OUT_MD, markdown)
  fs.mkdirSync(DIST_DIR, { recursive: true })
  fs.copyFileSync(OUT_MD, DIST_MD)

  process.stdout.write(`wrote ${path.relative(ROOT, OUT_MD)} and ${path.relative(ROOT, DIST_MD)}\n`)
}

main()
