import type { HubLink } from '../hub'
import type { HubStatus, Settings } from './api'

// Every screen of the hub, and what each screen gets from App.

export type SettingsSection = 'alerts' | 'display' | 'sharing' | 'wifi' | 'household' | 'rooms' | 'software' | 'about'

export type Route =
  | { name: 'home' }
  | { name: 'room'; room: string }
  | { name: 'sensor'; room: string; metric: string }
  | { name: 'history' }
  | { name: 'birds' }
  | { name: 'bird'; room: string }
  | { name: 'addBird' }
  | { name: 'settings'; section?: SettingsSection }

export type Go = (r: Route) => void

export type ScreenProps = {
  link: HubLink // live rooms and devices (hub.ts)
  go: Go
  settings: Settings | null // GET /api/settings (null until loaded)
  saveSettings: (changes: Partial<{ [K in keyof Settings]: Partial<Settings[K]> }>) => Promise<string | null>
  hub: HubStatus | null // GET /api/hub
  demo: boolean // ?demo: design data, no hub
}
