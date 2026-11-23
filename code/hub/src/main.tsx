import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import { CLOUD } from './cloud'
import './index.css'

// The hub's touchscreen (and a browser on the home network) gets the kiosk screens; the cloud
// build (VITE_SUPABASE_URL set) is the phone app.
const KioskApp = lazy(() => import('./kiosk/App'))
const PhoneApp = lazy(() => import('./phone/PhoneApp'))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{CLOUD ? <PhoneApp /> : <KioskApp />}</Suspense>
  </React.StrictMode>,
)
