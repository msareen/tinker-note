import type { DomProbe, Evidence } from '../lib/recovery/types.ts'

export const cleanProbe = (over: Partial<DomProbe> = {}): DomProbe => ({
  path: '/editor',
  lockScreen: false,
  createVaultScreen: false,
  vaultUnreachable: false,
  loading: false,
  onLogin: false,
  modalText: null,
  toastText: null,
  ...over,
})

export const evidence = (over: Partial<Evidence> = {}): Evidence => ({
  stepName: 'step',
  error: { name: 'Error', message: 'element not found' },
  url: 'http://localhost:3097/editor',
  title: 'Tinker Note',
  probe: cleanProbe(),
  bodyText: '',
  consoleErrors: [],
  pageErrors: [],
  network: [],
  dialogs: [],
  serverLog: [],
  files: {},
  ...over,
})
