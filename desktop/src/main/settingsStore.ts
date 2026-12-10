import fs from 'node:fs'
import path from 'node:path'
import { SettingsSchema, type DesktopSettings, type DesktopSettingsPatch, SettingsPatchSchema } from '../shared/ipc'

const DEFAULTS: DesktopSettings = SettingsSchema.parse({})

/** Small JSON file in `userData`. A missing or corrupt file means defaults, never a crash. */
export class SettingsStore {
  private value: DesktopSettings
  constructor(private file: string) {
    this.value = this.read()
  }

  private read(): DesktopSettings {
    try {
      const parsed = SettingsSchema.safeParse(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      return parsed.success ? parsed.data : { ...DEFAULTS }
    } catch {
      return { ...DEFAULTS }
    }
  }

  get(): DesktopSettings {
    return { ...this.value }
  }

  /** Throws a ZodError on an invalid patch; nothing is written then. */
  set(patch: DesktopSettingsPatch): DesktopSettings {
    const merged = SettingsSchema.parse({ ...this.value, ...SettingsPatchSchema.parse(patch) })
    this.value = merged
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2))
    fs.renameSync(tmp, this.file)
    return { ...merged }
  }
}
