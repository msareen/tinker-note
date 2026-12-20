import type { AppHost } from '@/src/host'
import { promptText } from './promptDialog'

/**
 * What the desktop shell adds to the shared app. Local mode (Phase 8) and the
 * Local/Vault panes (Phase 9) register here; this phase only identifies the shell.
 */
export const desktopHost: AppHost = {
  name: 'desktop',
  backends: [],
  fileOpenHandlers: [],
  // Electron has no window.prompt().
  promptText,
  // Export to PDF: a native Save dialog; a print document is rendered to PDF by main (main/pdf.ts).
  savePdf: (req) => window.tinkerDesktop.savePdf(req),
}
