import type { HubLink } from '../hub'
import type { Tab } from './ui'

// Every screen of the phone app and what each one gets from App.

export type PhoneRoute =
  | { name: 'home' }
  | { name: 'room'; room: string }
  | { name: 'sensor'; room: string; metric: string; full?: boolean } // full: landscape full-screen chart
  | { name: 'leak'; room: string; step: 1 | 2 } // Find the leak: 1 lift the bird, 2 camera
  | { name: 'help'; room: string | null } // Get help
  | { name: 'helpOnWay'; room: string | null } // after calling 911
  | { name: 'history' }
  | { name: 'birds' }
  | { name: 'bird'; room: string }
  | { name: 'settings' }

export type PhoneGo = (r: PhoneRoute) => void

export type PhoneProps = {
  link: HubLink // live rooms and devices (hub.ts; cloud or the hub itself)
  go: PhoneGo
  back: () => void // previous screen (or Home)
  demo: boolean // ?demo: the design's example data, no hub or cloud
}

export function tabOf(r: PhoneRoute): Tab {
  if (r.name === 'history') return 'history'
  if (r.name === 'birds' || r.name === 'bird') return 'birds'
  if (r.name === 'settings') return 'settings'
  return 'home'
}
