import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import { CLOUD } from './cloud'
import './index.css'

// The hub's touchscreen gets the kiosk screens. The phone app is the cloud build
// (VITE_SUPABASE_URL set), or the hub's own address with ?phone on the home network.
const KioskApp = lazy(() => import('./kiosk/App'))
const PhoneApp = lazy(() => import('./phone/App'))
const PHONE = CLOUD || new URLSearchParams(window.location.search).has('phone')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{PHONE ? <PhoneApp /> : <KioskApp />}</Suspense>
  </React.StrictMode>,
)
