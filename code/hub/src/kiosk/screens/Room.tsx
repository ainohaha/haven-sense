import type { Route, ScreenProps, SettingsSection } from '../routes'

// Placeholder: replaced by the real screen
export function Room(props: ScreenProps & { roomId: string }) {
  void (null as unknown as Route | SettingsSection)
  return <div className="flex-1 p-12 text-muted">Room {JSON.stringify(Object.keys(props))}</div>
}
