import fs from 'fs'
import path from 'path'

export interface CustomizationConfig {
  appName: string
  appShortName: string
  appDescription: string
  manifestId: string
  loginTagline: string
  blogTitle: string
  blogSubtitle: string
  telegramBotName: string
  telegramBotUrl: string
}

const DEFAULTS: CustomizationConfig = {
  appName: 'Tinker Note',
  appShortName: 'Tinker Note',
  appDescription: 'Markdown notes reader and editor',
  manifestId: 'com.tinkernote.app',
  loginTagline: 'Private markdown notes',
  blogTitle: 'Blog',
  blogSubtitle: 'Published notes',
  telegramBotName: 'TinkerNoteBot',
  telegramBotUrl: 'https://t.me/TinkerNoteBot',
}

let cached: CustomizationConfig | null = null

export function getCustomization(): CustomizationConfig {
  if (cached) return cached
  try {
    const raw = fs.readFileSync(
      path.join(process.cwd(), 'public/customization-config.json'),
      'utf8'
    )
    cached = { ...DEFAULTS, ...JSON.parse(raw) }
  } catch {
    cached = { ...DEFAULTS }
  }
  return cached!
}
