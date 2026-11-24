import type { Contacts } from '../data'

// ?demo&screen=settings: example emergency numbers (names and address from the Get help and
// Help on the way frames; 555 numbers). Nothing is saved to the phone in the demo.
// Extra demo params: push=on|off|blocked|needs-install (alerts row), sheet=gas|address|... (open
// that editor), local=1 (as opened from the hub at home: no alerts, no sign out).

const q = new URLSearchParams(window.location.search)

export const DEMO_CONTACTS: Contacts = {
  address: '24 Maple Ave',
  gasName: 'Riverside Gas & Electric',
  gasPhone: '1-800-555-0142',
  electricName: 'Riverside Gas & Electric',
  electricPhone: '1-800-555-0199',
  contactName: 'Alex',
  contactPhone: '(555) 201-3344',
  technicianPhone: '1-800-555-0100',
  shareReadings: true,
}

export const DEMO_PUSH = q.get('push') ?? 'off'
export const DEMO_SETTINGS_SHEET = q.get('sheet')
export const DEMO_LOCAL = q.has('local')
