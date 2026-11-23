import type { Route, ScreenProps, SettingsSection } from '../routes'

// Placeholder: replaced by the real screen
export function SettingsScreen(props: ScreenProps & { section: SettingsSection }) {
  void (null as unknown as Route | SettingsSection)
  return <div className="flex-1 p-12 text-muted">SettingsScreen {JSON.stringify(Object.keys(props))}</div>
}
