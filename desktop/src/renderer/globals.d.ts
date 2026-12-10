import type { TinkerDesktopApi } from '../shared/ipc'

declare global {
  interface Window {
    tinkerDesktop: TinkerDesktopApi
  }
}
export {}
