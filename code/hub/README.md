# Haven hub: dashboard and backend

| Folder | What |
|---|---|
| `backend/` | Flask hub (`haven_hub.py`), BOS detector (`bos.py`), cloud link (`cloud.py`), test tools (`scenes.py`, `bos_replay.py`, `test_bos.py`, `fake_devices.py`) |
| `src/` | React dashboard (`App.tsx` screens, `hub.ts` data, `cloud.ts` Supabase, `index.css`) |
| `public/` | Phone-app files: `manifest.webmanifest`, `sw.js` (alerts), `icons/` (placeholders) |
| `pi/` | Pi installer and kiosk launcher |

The build setup (`index.html`, `src/main.tsx`, `vite.config.*`, `tsconfig*`, the lockfile and `public/assets/`, which holds the Figma images) lives in `~/Documents/haven_hub` on the Mac. It is not in this repo yet.

## Two builds of the same app

**Kiosk.** The Pi's touchscreen, and any browser on the home network, use this build. It talks to the hub directly and shows the live camera.

```bash
pnpm install
```

```bash
pnpm build
```

This writes `dist/`. Copy it to the Pi with `Update Haven Pi.command`.

**Phone app.** This build is hosted online. Its data comes from Supabase, so it works from anywhere, but it shows no camera picture. Set three variables when you build:

```bash
VITE_SUPABASE_URL=https://<project>.supabase.co VITE_SUPABASE_ANON_KEY=<anon key> VITE_VAPID_PUBLIC_KEY=<public VAPID key> pnpm build --outDir dist-phone
```

Host `dist-phone/` on a free static host such as Netlify or Vercel, and open the URL on the phone. On iPhone, use Share > Add to Home Screen, open Haven from the Home Screen, sign in, then go to Devices > Turn on alerts. The anon key is meant to be public, because the database rules limit what it can reach. The service key stays on the Pi. See `../cloud/README.md`.

Add these two lines to `index.html`'s `<head>`, so iPhones find the app icon and manifest reliably. The app also adds them itself at runtime.

```html
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/icon-192.png">
```

## What the screens can do now

- **Hush.** It appears on the home dial and the room page while a room is in Attention or GET OUT. The speaker stays quiet for 5 minutes and the screens keep showing the danger. "Sound again" undoes it, and the alarm sounds again sooner if the level gets worse.
- **Privacy mode.** It appears on the room page's camera. No picture is shown anywhere, and gas detection keeps running.
- **Phone only.** Sign-in by email link, alerts on/off, and Sign out are on the Devices page. "Test alarm" is hidden on the phone, because it needs the home network.

## Test without hardware

```bash
cd backend && HAVEN_PORT=8010 python haven_hub.py
```

```bash
python backend/fake_devices.py --hub localhost:8010 --scenario hand_jet
```

```bash
VITE_HUB_URL=http://localhost:8010 pnpm dev
```

```bash
cd backend && pytest test_bos.py
```

```bash
python backend/bos_replay.py --synthetic all
```

The second command also accepts `--co-hold 40` to hold CO at an Attention level.
