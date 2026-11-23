import type { Route, ScreenProps, SettingsSection } from '../routes'

// Placeholder: replaced by the real screen
export function Birds(props: ScreenProps & { route: Route }) {
  void (null as unknown as Route | SettingsSection)
  return <div className="flex-1 p-12 text-muted">Birds {JSON.stringify(Object.keys(props))}</div>
}
