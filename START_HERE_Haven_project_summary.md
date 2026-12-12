# Haven: project summary and handoff (as of 2026-11-16)

Paste or attach this file at the start of a new Claude chat, together with the `code/` folder, so Claude knows where the project stands. The code is on GitHub at `ainohaha/haven-sense`; the newest work is on the branch `claude/haven-project-onboarding-a1c6vm` (not merged into `main` yet).

**To Claude:** this is the Haven project for a Harvard phygital course. Work from the current code in `code/`. Don't start new sketches from scratch. **Never remove BOS (the camera gas-plume detection).** It is the core of the design.

---

## 1. What Haven is

Haven is a home gas and air-safety system with three parts.

| Part | Hardware | What it does |
|---|---|---|
| **Gas node** | Seeed XIAO ESP32S3 Sense (camera) | Has a CO sensor (DFRobot SEN0466, I2C on D4/D5), a methane sensor (Fermion SEN0565 MEMS, analog on D0), a MAX98357A amp + speaker (D8/D9/D10) and an RGB LED (R D6, G D3, B D1). It streams grayscale camera frames to the hub for **BOS** (background-oriented schlieren), which detects visible gas plumes. If the hub goes silent for 15 s, it runs its own BOS as a fallback. |
| **AQI unit ("the bird")** | XIAO ESP32S3 + Sensirion SEN66 (Adafruit breakout, I2C D4/D5) | A detachable unit measuring PM2.5, CO2, VOC, NOx, temperature and RH. It posts JSON to the hub every 2 s. |
| **Pi hub** | Raspberry Pi 5 + touchscreen | Runs a Flask backend on port 5000 and a React kiosk dashboard. It hosts its own Wi-Fi hotspot, **HavenHub** (its password is the one `pi/setup.sh` was run with; the firmware reads it from `wifi_secrets.h`, see `wifi_secrets.example.h`), at **10.42.0.1**. |

Pi details:
- Username: `haventeam`
- Hostname: `haven`
- Hub folder on the Pi: `/home/haventeam/haven_hub/`. The backend is in `/home/haventeam/haven_hub/backend/` and runs as the systemd service `haven-hub`.
- The Python venv is at `~/haven`.
- The kiosk browser starts on boot. To get to a desktop terminal: **Alt+F4**, then **Ctrl+Alt+T**.

Both boards are currently set to device `node-kids` / `aqi-kids`, in room `kids_bedroom`.

## 2. Where the files are (on the Mac)

| What | Path |
|---|---|
| Gas node (bird) sketch | `~/Documents/Arduino/haven_gas_node/` with `haven_gas_node.ino`, `bos_node.h`, `canary_audio.h` and your own `wifi_secrets.h` (copied from `wifi_secrets.example.h`, kept out of git; all four are needed; `sync_dashboard.command` copies them; repo: `code/arduino/haven_gas_node/`) |
| AQI unit (nest) sketch | `~/Documents/Arduino/haven_aqi_unit/` with `haven_aqi_unit.ino`, `led_state.h` (the room light) and your own `wifi_secrets.h` (from `wifi_secrets.example.h`, kept out of git; repo: `code/arduino/haven_aqi_unit/`) |
| Hub backend (Flask) | `~/Documents/haven_hub/backend/haven_hub.py` |
| Hub BOS detector | `~/Documents/haven_hub/backend/bos.py` |
| Hub cloud link (Supabase) | `~/Documents/haven_hub/backend/cloud.py` |
| Board simulator for testing | `~/Documents/haven_hub/backend/fake_devices.py` (camera scenes from `scenes.py`) |
| BOS test tools | `backend/scenes.py`, `bos_replay.py`, `test_bos.py`; node: `code/arduino/tests/` |
| Canary sound builder | `code/arduino/make_canary_audio.py` + `code/arduino/audio_src/` |
| Cloud schema, push function, setup | `code/cloud/` (README.md) |
| Dashboard (React/Vite) | `~/Documents/haven_hub/src/` (App.tsx, hub.ts, cloud.ts, index.css) and `public/` (manifest, sw.js, icons). The built files are in `dist/`. The build setup (index.html, main.tsx, vite config, lockfile, `public/assets/` Figma images) is only on the Mac, not in the repo. |
| Pi installer | `~/Documents/haven_hub/pi/setup.sh` (also kiosk.sh) |
| One-click Pi updater | `~/Desktop/Update Haven Pi.command` (the Mac must be on HavenHub) |

Copies of all the code are in `code/` next to this file.

- **Arduino:** board XIAO_ESP32S3, core 3.3.x. PSRAM must be "OPI PSRAM" and "USB CDC On Boot" must be Enabled.
- **Dashboard rebuild:** `pnpm build` in `~/Documents/haven_hub`.
- **Local test on the Mac:** run `HAVEN_PORT=8010 python backend/haven_hub.py` and `python backend/fake_devices.py --hub localhost:8010`. Port 5000 on a Mac is taken by AirPlay.

## 3. How it works

**Data flow**
- Each board POSTs JSON to `http://10.42.0.1:5000/api/ingest`. The hub replies `{"alarm":0|1|2, "hush_s":N}`, and the node drives its LED and speaker from that reply.
- The hub pulls the gas node's camera stream (`:81/stream`, grayscale 240x240, JPEG quality 92) and runs `bos.py` on it.
- Other endpoints:
  - `/api/state`: everything the dashboard shows
  - `/api/devices`
  - `/video/<device>.mjpg`: the overlay view; `?raw=1` gives the plain camera
  - `/api/reref/<device>`: re-learn the background
  - `/api/hush/<room>`: POST = dismiss the alarm sound for 5 min, DELETE = sound again
  - `/api/privacy/<device>`: privacy mode on/off (no picture anywhere, detection keeps running)
  - `/api/record/<device>?label=&seconds=`: record a camera clip for tuning (plus `/mark?event=gas_on|gas_off`, `/stop`)
- The boards find the hub at `HUB_IP = "10.42.0.1"`. Setting it to `""` makes them use mDNS (`haven.local`) instead.

**Alarm rule (user decision)**
- **GET OUT / danger / alarm 2** fires only when **BOS sees a plume AND CO or methane is at "attention" or above.**
- A plume alone, or high gas alone, gives **attention** (alarm 1), not GET OUT.
- Implemented in the hub (`CONFIRM_METRICS = ("co","ch4_ratio")`, `CONFIRM_AT = "attention"`) and in the node (`combineLevels()`).
- **Why the gate exists (user decision):** BOS misreads (people walking in frame, etc.), so "seeing" needs "sensing" to confirm it. The gate is there to stop false alarms from BOS, which is meant for gases that BOS/OGI cameras can see.
- **Exception, sustained CO (decided 2026-11-11):** CO goes to GET OUT on its own, scaled by concentration and time, because exposure effects scale with both, and diffuse CO is rarely visible to BOS.
  - Each reading adds (seconds since the last reading) / T(ppm) to an exposure score. GET OUT fires at 1.0 while CO is still ≥ 30 ppm, and clears when CO drops below 30 ppm.
  - T(ppm) passes through the **earliest** alarm time UL 2034 allows at each test point: 70 ppm 60 min (UL window 60-240), 150 ppm 10 min (10-50), 400 ppm 4 min (4-15). It is log-log interpolated between points and held at 4 min above 400 ppm.
  - Below 70 ppm (or while warming up or offline) the score decays with a 240 min half-life, the room-air COHb half-life, which published sources put at about 3-6 h. A repeat exposure therefore re-escalates sooner.
  - A gap in readings counts as at most 10 s of exposure.
  - Hub: `CO_DOSE_*`, `update_co_dose()`, and `co_exposure` in each room of `/api/state`. Node: `CO_DOSE_*`, `updateCoDose()`, `localLevel()`, and `co_dose` in `/status`. Keep the two in sync.
  - **Methane stays gated:** the SEN0565 is qualitative only (DFRobot wiki).
  - Test on the Mac: `python backend/fake_devices.py --hub localhost:8010 --no-plume --co-hold 400` gives GET OUT after about 4 min.

**Thresholds** (in `haven_hub.py` METRICS):
- CO: attention 30 ppm, danger 70 ppm (UL 2034 points).
- Methane: as a ratio to its clean-air baseline: fair 1.2x, attention 1.5x, danger 2.0x. These are placeholders that need calibration.
- PM2.5: EPA AQI breakpoints.
- CO2, VOC and NOx: partly placeholders.
- CO and CH4 show "Warming up" for the first 5 minutes after power-on. The CH4 baseline is taken after warm-up.

**BOS (redesigned 2026-11-16)**

Why: the old detector could never see a lighter or spray demo. A hand or aerosol mist made 2+ blocks look like "movement", and that paused ALL detection for 3 s, so a plume never confirmed while a hand was in view.

- **Solid objects are handled locally.** A block counts as solid if the background no longer matches the reference after undoing the measured shift (normalised cross-correlation below 0.6), or if it shifts by more than 6 px. Plain blocks use a brightness change above 30. Solid blocks are masked, grown by 12 px and held for 0.7 s. The rest of the view is still watched, so gas next to a hand is seen. Detection only pauses when something covers more than 35% of the view, and then for 1.5 s.
- **A plume must shimmer.** The cluster's frame-to-frame change has to exceed its own noise level. Shadows, moved objects and a bumped camera don't shimmer.
- **Confirmation.** The alarm needs hits in 60% of the frames over 2 s. It clears after 1.5 s without a hit, but not while something solid covers the plume.
- **Upkeep.** An object that stays put for 15 s, or a change that never shimmers for 30 s, is copied into the reference for those blocks only. Those blocks then re-measure their noise.
- **Hub settings (`bos.py`).** Optical flow on contrast-normalised frames, 8 px blocks, a cluster of 6 blocks, k_sigma 5. About 20 ms per frame on a laptop.
- **Node fallback (`bos_node.h`).** The same ideas without optical flow: 16 px blocks, a cluster of 3, an unwarped match with a 0.4 threshold, shimmer measured against a frame at least 100 ms old, and brightness matched by the median block.
- **Synthetic results.** 11 scenes pass on both detectors: plume, hand+jet, aerosol, walker, hand wave, hand held still 20 s, lights, shadow, camera bump, walker+plume, and a still scene. The jet and aerosol alarm in 1.2 s with a hand in view. The hub still catches a plume shifting the background by about 0.15 px.
- **NOT yet tuned on real clips.** Record them with `/api/record`, then run `python backend/bos_replay.py ~/haven_clips/<device>/<clip> --check`.
- **Camera.** 240x240 square, mounted upside down, grayscale, JPEG q92, streamed at up to 15 fps.
- **Overlay.** Orange density only, no boxes.
- **Physical setup helps a lot.** Use a matte, high-contrast random-dot background 0.5-1 m behind the gas, focus on the background, and light it brightly so the locked exposure stays short.

**Alarm sounds (gas node)**
- The sounds are real canary song: xeno-canto XC347441 by Tero Linjama, licensed CC BY-NC-SA 4.0. The credit is in `code/arduino/audio_src/ATTRIBUTION.md`.
- Attention plays a 1.4 s phrase once, from 27.63-28.99 s of the recording.
- GET OUT loops a 4.9 s dense trill at full volume, from 7.18-12.18 s. The user chose canary song only, with no beeps or voice.
- To change the passages, run `python make_canary_audio.py preview`, listen to `audio_src/preview/`, then `build --attention A-B --getout C-D`. Re-flash afterwards.
- Volume is set by `ATTENTION_VOLUME` 0.5 and `GETOUT_VOLUME` 1.0 in the sketch. Lower GET OUT if the XIAO resets (brownout).
- Bench test: `http://<node-ip>/song?name=attention|getout`.

**Hush (dismiss), user decision: hush then re-arm**
- Hush quiets the speaker for 5 min (`HUSH_S`). Screens and LEDs keep showing the real level.
- It ends early if the level rises, for example Attention to GET OUT, or when the room clears.
- It can be triggered from the hub screen, the phone, or `POST /api/hush/<room>`.

**Privacy mode**
- It is set per camera and saved in `~/.haven/settings.json` on the Pi.
- While it is on, both video views show a placeholder, nothing is recorded, and BOS keeps running.

**Cloud and phone (Supabase, user decision)**
- `cloud.py` on the Pi only makes outgoing calls. It uploads readings every 10 s and events, through a SQLite outbox that keeps them while offline. It also uploads the latest state every 2 s. Every 2 s it checks for phone commands (hush, unhush, privacy, reref) and refuses any older than 2 min. Video is never uploaded.
- The phone app is the same React app built with Supabase settings. It has email sign-in, live state, hush, privacy, alerts on/off, and no camera. Alerts come through Web Push from the `notify` Edge Function. On iPhone they need iOS 16.4+ and the app added to the Home Screen.
- Internet for the Pi comes from a USB Wi-Fi adapter on wlan1. HavenHub stays on wlan0.
- The cloud is off until `~/.haven/cloud.env` exists. Setup steps are in `code/cloud/README.md`.

**Dashboard**
- Home screen: an overall dial plus 4 rooms (Main bedroom, Kid's bedroom, Kitchen, Utility room).
- Room page: 6 metric cards and the live camera.
- Camera controls on the room page: **Plain camera / Show detection**, **Privacy mode / Show camera**, **Full screen / Exit full screen** (Esc also exits).
- **Hush alarm for 5 min** under the dial and on the room page while a room alerts; "Alarm hushed · m:ss left · Sound again" while hushed.
- Phone layout (under 820 px): bottom tab bar, stacked cards.
- Badges: "Gas plume detected" or "Possible gas, sensors normal".
- History is stored in the browser's localStorage.

## 4. Where things stand right now

**Done on the Mac, tested in simulation:**
- All the changes above: alarm rule, motion rejection, whole-view BOS, sensitivity, square and flipped camera, plain/fullscreen buttons.
- The sketches compile.
- Tests passed:
  - People walking through: no alarm.
  - Faint, normal and strong plumes: alarm in about 2 s.
  - A still scene for 30 s: no false alarm.
  - All alarm-rule combinations: correct.

**NOT yet done:**

1. **The new hub code and dashboard have not reached the Pi.** The user still sees the old version: black boxes, no camera buttons, too sensitive. The attempt to copy over SSH failed (the commands were run on the Pi instead of the Mac).
2. **The Mac can't join HavenHub.** macOS keeps asking for a "WPA3 password", and the hotspot password doesn't work. Cause: the Pi hotspot advertises WPA2/WPA3 with PMF, which the Pi's Wi-Fi chip handles badly, so the boards connect but the Mac doesn't.

   **Fix: run on the Pi itself, with a USB keyboard** (Alt+F4, then Ctrl+Alt+T):
   ```
   sudo nmcli connection modify HavenHub wifi-sec.key-mgmt wpa-psk wifi-sec.pmf disable wifi-sec.psk '<your hotspot password>' && sudo nmcli connection up HavenHub
   ```
   - If an old phone-hotspot connection exists from an earlier test, delete it with `sudo nmcli connection delete <its name>` and `sudo nmcli connection modify HavenHub connection.autoconnect yes`.
   - `pi/setup.sh` now includes `wifi-sec.pmf disable` for future installs.
   - Alternative: an Ethernet cable from the Pi to the Mac, then `ssh haventeam@haven.local`.
3. **After the Mac is on HavenHub:**
   - Double-click `~/Desktop/Update Haven Pi.command`. It copies `backend/haven_hub.py`, `backend/bos.py` and `dist/` to `~/haven_hub` on the Pi, checks them, and reboots the Pi.
   - Optional, so Claude can SSH in without a password: `ssh-copy-id haventeam@10.42.0.1`.
   - Manual alternative, run **on the Mac**:
     ```
     cd ~/Documents/haven_hub && COPYFILE_DISABLE=1 tar --no-mac-metadata -czf - backend/haven_hub.py backend/bos.py dist | ssh haventeam@10.42.0.1 'cd ~/haven_hub && rm -rf dist && tar xzf -' && ssh -t haventeam@10.42.0.1 sudo reboot
     ```
4. **Re-flash the gas node** (`haven_gas_node.ino`) from Arduino IDE to get the new firmware. Re-flash the AQI unit too if it hasn't been. Don't compile in another tool at the same time: it clashes with the IDE's build cache ("elf does not exist").
5. **Check on the real hardware:**
   - camera buttons visible;
   - no black boxes;
   - walking past doesn't trigger;
   - sensitivity is OK;
   - a real plume plus CO/CH4 gives GET OUT.
6. ~~Decide on the CO-only escalation~~: decided and implemented (see the alarm rule above). It needs the hub files copied to the Pi and the gas node re-flashed.

**Update, later on 2026-11-11:** the user reported that everything is working, i.e. items 1-5 above were resolved on the hardware. The code is now in GitHub (`ainohaha/haven-sense`).

## 4b. Next steps (as of 2026-11-20)

Nothing from 2026-11-16 is on the hardware yet.

1. **Sync the Mac and push the dashboard build files: one script.** First time only, run `git clone https://github.com/ainohaha/haven-sense.git ~/Documents/haven-sense`. Then double-click `code/mac/sync_dashboard.command`. It backs up the Mac folders, copies the newest hub, dashboard and sketches onto the Mac, and builds the dashboard. It then pushes the build files only the Mac has to the branch `mac-dashboard-files` and opens the pull request page. Afterwards, run `Update Haven Pi.command`, which the script puts on the Desktop.
2. **Flash the gas node** from `~/Documents/Arduino/haven_gas_node/`, which the sync script fills with three files, which holds three files. Then try `/song?name=getout` and a hush.
3. **Record real clips** and tune: lighter, aerosol, a person walking, a hand wave without gas, a still scene for 60 s, and lights switching. Use `/api/record`, then `bos_replay.py`. The methane column in each clip's `meta.jsonl` shows whether the SEN0565 reacts to butane. GET OUT for a lighter needs that.
4. **Cloud: one script.** Double-click `code/cloud/setup_cloud.command`. It creates the Supabase project on your account and does everything else it can. It then lists what is left for you: putting the phone app online, setting the Site URL, and the USB Wi-Fi adapter. The cloud parts were tested against a mock Supabase, a local Postgres and stand-in CLI responses, not a live project.

## 4c. New hub screens (2026-11-23)

The touchscreen now runs the "Haven Hub - Screens" Figma design (1024 x 600): Home, full-screen alerts, night mode, screensaver, Room, Sensor charts, History, Birds (add, self-test, calibrate, on-screen keyboard) and Settings. The old dashboard is now only the phone app (cloud build).

- The hub keeps its own history (`~/.haven/history.sqlite`, 30 days), so charts and History work without internet.
- Alerts take over the screen in Danger. Tapping the dial asks to confirm, then shows Home with the live reading; the alarm keeps sounding. There is no hush button on the hub screen (the phone app still has it).
- `?demo=<state>` in the address shows the design's example data (see `code/hub/src/kiosk/demo.ts`).
- Thresholds follow the design's scale: CO Elevated 35 ppm (was 30), so re-flash the gas node.

To put it on the Pi: run `code/mac/sync_dashboard.command`, then `Update Haven Pi.command`. The updater now also copies `registry.py` and `store.py`, and asks for the Pi password once to let the hub set the screen brightness and restart the Pi.

## 4d. New phone app (2026-11-24)

The phone app now follows the Figma "Mobile - iPhone 16" page: Home (clear, attention, danger), Room, Sensor chart and full-screen chart, Find the leak, Get help, Help on the way, History, Birds, Bird and a Settings tab.

- Cloud build (Supabase): sign in, live data from anywhere. At home, `http://10.42.0.1:5000/?phone` opens the same app straight from the hub, with no sign-in and with the camera picture.
- Calls are real `tel:` links. 911 is always there; gas, electric, emergency contact, technician and the home address are entered once in Settings and stay on that phone.
- Before using it with the cloud: re-run `code/cloud/schema.sql` (the end of the file adds the chart function and the new phone commands; safe to run again) and redeploy the `notify` function.
- Simulated in the UI for how the product will work (src/sim.ts and the Help screens): bird battery and nest (the prototype birds are mains powered), and sharing live readings with responders (a toggle that logs the step). Responder arrival times are not shown.
- Methane is shown in % LEL everywhere. The hub estimates it from the sensor's ratio to clean air (`ch4_lel_from_ratio` in haven_hub.py: 1.2x = 1 %, 1.5x = 10 %, 2.0x = 20 % LEL, the same alarm limits as before) until a calibrated sensor reports % LEL.

## 4e. Airflow (2026-11-26)

Measured only, nothing simulated:

- **In the camera's view** (`backend/airflow.py`, fed by `bos.py`): BOS velocimetry follows how the refraction pattern of warm or cool air (vents, radiators, window drafts, cooking, people) or gas moves between frames. The hub's camera picture shows arrows, and the Room pages say "In view: Air moving right" or "rising to the left". Directions are in the picture, not in 3D. Air at the same temperature as the room is invisible to any camera. Warm air and gas look alike to BOS, so a warm draft can also show "Possible gas, sensors normal"; GET OUT still needs a sensor.
- **Through the home** (`backend/ventilation.py`, every 5 min from the hub's stored readings):
  - each room's fresh-air rate (air changes per hour) from how fast CO₂ falls after people leave (a lower bound if someone stayed);
  - which rooms' air reaches it, from CO₂, particle and fume changes that show up there a few minutes later.
  - Shown under "Air movement" on the Room pages and at `GET /api/airflow`. Needs several hours of history before anything appears.
- Tests: `test_airflow.py` (directions on synthetic drafts, nothing for people, shadows, lights, a camera bump) and `test_ventilation.py`.

## 4f. Window advice (PR #7, 2026-11-30)

Per-room advice to open, keep closed, check or close a window, from measured data within 2 miles of Harvard SEAS (`docs/window_advice.md`). It needs keys in `~/.haven/outdoor.env` on the Pi:

```
AIRNOW_API_KEY=...
PURPLEAIR_API_KEY=...
SYNOPTIC_TOKEN=...
```

Without them the advice stays empty, by design. Rain comes from NOAA radar (MRMS, no key) and needs `eccodes` in the hub's venv (`~/haven/bin/pip install eccodes`; the updater does this). Screens: not yet (Jessy).

## 5. History (short)

- **2026-11-02/03:** first node firmware (camera BOS plume alert, LEDs, speaker chirp) and the first Pi hub.
- **2026-11-09:** dashboard replaced with the "Home Air Quality Monitor" Figma Make screens, wired to live data. The architecture changed to two boards (gas node + AQI bird) and a Flask hub. BOS was briefly dropped by a pasted design and **restored at the user's insistence**. Pi flashed and set up with `setup.sh`; the HavenHub hotspot is up.
- **2026-11-11:**
  - Debugged "no sensor data". The sensors were warming up, and the hub IP was hard-coded.
  - Tried a phone hotspot, then went back to HavenHub.
  - Fixed BOS false alarms: frozen-change re-learn, motion rejection, 2 s confirm.
  - New alarm rule (plume + gas).
  - Square, flipped camera; plain/fullscreen buttons; whole-view BOS; lower sensitivity.
  - Blocked on getting the update onto the Pi: the Mac can't join the WPA3 hotspot. Later resolved.
  - Code pushed to GitHub. Sustained-CO escalation added to hub and node (exposure score on UL 2034 points); node compiles for XIAO_ESP32S3 core 3.3.2 with OPI PSRAM.
- **2026-11-16:** Detection redesigned so a lighter or spray next to a hand is seen, with a synthetic test bench for the hub and the node and clip recording for real tuning. Overlay boxes removed. Privacy mode added. Real canary song from xeno-canto for Attention and GET OUT. Hush (dismiss) added. Supabase cloud link with phone commands and push alerts. The phone web app got sign-in, hush and privacy.
