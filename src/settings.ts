const PREFIX = 'bounty.'

export type SettingKey =
  | 'ghToken'
  | 'gistId'
  | 'passphrase'
  | 'lastSyncAt'
  // the Claude connector. Its address is a setting, not a constant, because
  // this repo is public and the address needn't be.
  | 'shareUrl'
  | 'shareToken'
  | 'shareLastAt'
  | 'shareError'
  | 'appliedOps'

export function getSetting(key: SettingKey): string {
  return localStorage.getItem(PREFIX + key) ?? ''
}

export function setSetting(key: SettingKey, value: string) {
  if (value) localStorage.setItem(PREFIX + key, value)
  else localStorage.removeItem(PREFIX + key)
}

export function syncConfigured(): boolean {
  return !!getSetting('ghToken') && !!getSetting('passphrase')
}

export function shareOn(): boolean {
  return !!getSetting('shareUrl') && !!getSetting('shareToken')
}
