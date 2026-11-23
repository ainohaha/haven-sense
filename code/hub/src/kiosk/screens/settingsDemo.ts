import type { HubStatus, Settings } from '../api'

// ?demo data for the Settings screens: the values shown in the Figma frames.

export const DEMO_SETTINGS: Settings = {
  rooms: [
    { id: 'main_bedroom', name: 'Main bedroom', icon: 'bed', code: 'MB-01' },
    { id: 'kids_bedroom', name: 'Kid’s bedroom', icon: 'bear', code: 'KB-01' },
    { id: 'kitchen', name: 'Kitchen', icon: 'kitchen', code: 'KT-01' },
    { id: 'utility_room', name: 'Utility room', icon: 'utility', code: 'UT-01' },
  ],
  alerts: { volume: 80, voice: true, quiet_hours: { on: true, start: '20:00', end: '07:00' }, emergency_contact: '' },
  display: { brightness: 70, timeout_s: 120, night_mode: true, screen_off_night: false },
  sharing: { gas_utility: true, utility_name: 'Riverside Gas & Electric', monthly_report: true, technician_access: false, live_feed_app: true },
  network: { keep_local: true },
  software: { auto_update: true },
  hub: { name: 'Haven Hub', model: 'H1', serial: 'HH-2026-04417' },
}

export const DEMO_HUB: HubStatus = {
  wifi: { ssid: 'Home-5G', signal: 82, connected: true },
  ip: '192.168.1.42',
  internet: true,
  hostname: 'havenhub',
  cloud: { enabled: true, online: true },
  version: '2.5.0',
  name: 'Haven Hub',
  model: 'H1',
  serial: 'HH-2026-04417',
}

/** Bird firmware and camera per room, as /api/birds and the live link would report them */
export const DEMO_FIRMWARE = '1.8.2'
export const DEMO_CAMERA_ROOMS = ['kids_bedroom']
