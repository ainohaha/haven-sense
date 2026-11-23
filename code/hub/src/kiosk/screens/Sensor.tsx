import type { Route, ScreenProps, SettingsSection } from '../routes'

// Placeholder: replaced by the real screen
export function Sensor(props: ScreenProps & { roomId: string; metric: string }) {
  void (null as unknown as Route | SettingsSection)
  return <div className="flex-1 p-12 text-muted">Sensor {JSON.stringify(Object.keys(props))}</div>
}
