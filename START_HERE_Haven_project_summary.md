# Haven: project summary and handoff (as of 2026-11-11)

Paste or attach this file at the start of a new Claude chat, together with `Haven_transcript.md` and the `code/` folder, so Claude knows where the project stands.

**To Claude:** this is the Haven project for a Harvard phygital course. Work from the current code in `code/`. Don't start new sketches from scratch. **Never remove BOS (the camera gas-plume detection).** It is the core of the design.

---

## 1. What Haven is

Haven is a home gas and air-safety system with three parts.

| Part | Hardware | What it does |
|---|---|---|
| **Gas node** | Seeed XIAO ESP32S3 Sense (camera) | Has a CO sensor (DFRobot SEN0466, I2C on D4/D5), a methane sensor (Fermion SEN0565 MEMS, analog on D0), a MAX98357A amp + speaker (D8/D9/D10) and an RGB LED (R D6, G D3, B D1). It streams grayscale camera frames to the hub for **BOS** (background-oriented schlieren), which detects visible gas plumes. If the hub goes silent for 15 s, it runs its own BOS as a fallback. |
| **AQI unit ("the bird")** | XIAO ESP32S3 + Sensirion SEN66 (Adafruit breakout, I2C D4/D5) | A detachable unit measuring PM2.5, CO2, VOC, NOx, temperature and RH. It posts JSON to the hub every 2 s. |
| **Pi hub** | Raspberry Pi 5 + touchscreen | Runs a Flask backend on port 5000 and a React kiosk dashboard. It hosts its own Wi-Fi hotspot, **HavenHub** (password `havenhub123`), at **10.42.0.1**. |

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
| Gas node sketch | `~/Documents/Arduino/haven_gas_node/haven_gas_node.ino` |
| AQI unit sketch | `~/Documents/Arduino/haven_aqi_unit/haven_aqi_unit.ino` |
| Hub backend (Flask) | `~/Documents/haven_hub/backend/haven_hub.py` |
| Hub BOS detector | `~/Documents/haven_hub/backend/bos.py` |
| Board simulator for testing | `~/Documents/haven_hub/backend/fake_devices.py` |
| Dashboard (React/Vite) | `~/Documents/haven_hub/src/` (App.tsx, hub.ts, index.css). The built files are in `dist/`. |
| Pi installer | `~/Documents/haven_hub/pi/setup.sh` (also kiosk.sh) |
| One-click Pi updater | `~/Desktop/Update Haven Pi.command` (the Mac must be on HavenHub) |
| Course docs | `~/Desktop/Harvard/phygital/` |

Copies of all the code are in `code/` next to this file.

- **Arduino:** board XIAO_ESP32S3, core 3.3.x. PSRAM must be "OPI PSRAM" and "USB CDC On Boot" must be Enabled.
- **Dashboard rebuild:** `pnpm build` in `~/Documents/haven_hub`.
- **Local test on the Mac:** run `HAVEN_PORT=8010 python backend/haven_hub.py` and `python backend/fake_devices.py --hub localhost:8010`. Port 5000 on a Mac is taken by AirPlay.

## 3. How it works

**Data flow**
- Each board POSTs JSON to `http://10.42.0.1:5000/api/ingest`. The hub replies `{"alarm":0|1|2}`, and the node drives its LED and speaker from that reply.
- The hub pulls the gas node's camera stream (`:81/stream`, grayscale 240x240, JPEG quality 92) and runs `bos.py` on it.
- Other endpoints:
  - `/api/state`: everything the dashboard shows
  - `/api/devices`
  - `/video/<device>.mjpg`: the overlay view; `?raw=1` gives the plain camera
  - `/api/reref/<device>`: re-learn the background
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

**BOS tuning** (the same rules in hub `bos.py` and the node fallback)
- **Coverage:** watches the **whole camera view** (`watch_whole_view = True`); no areas are blacked out.
- **Sensitivity:** `k_sigma 6`, `min_cluster_blocks 4`. These were raised after the user said it was "way too sensitive".
- **Movement rejection:** a block counts as an object or person moving rather than gas when either:
  - it shifts more than 2.5 px, or
  - its brightness changes by more than 18.

  If 2 or more blocks do this, detection pauses for 3 s.
- **Confirmation:** a plume must persist for **2 s** before it confirms.
- **Re-learning the scene:**
  - after 30 s of a frozen change (camera bumped, object moved);
  - after 15 s of a static blocker;
  - after 10 s of a global change (lights).
- **Camera:** 240x240 square, mounted upside down (`CAM_UPSIDE_DOWN true`, vflip + hmirror), grayscale, high-quality JPEG. Compression noise breaks BOS.

**Dashboard**
- Home screen: an overall dial plus 4 rooms (Main bedroom, Kid's bedroom, Kitchen, Utility room).
- Room page: 6 metric cards and the live camera.
- Camera controls on the room page: **Plain camera / Show detection**, **Full screen / Exit full screen** (Esc also exits).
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
2. **The Mac can't join HavenHub.** macOS keeps asking for a "WPA3 password", and `havenhub123` doesn't work. Cause: the Pi hotspot advertises WPA2/WPA3 with PMF, which the Pi's Wi-Fi chip handles badly, so the boards connect but the Mac doesn't.

   **Fix: run on the Pi itself, with a USB keyboard** (Alt+F4, then Ctrl+Alt+T):
   ```
   sudo nmcli connection modify HavenHub wifi-sec.key-mgmt wpa-psk wifi-sec.pmf disable wifi-sec.psk havenhub123 && sudo nmcli connection up HavenHub
   ```
   - If an old "aino-phone" connection exists from an earlier test, run `sudo nmcli connection delete aino-phone` and `sudo nmcli connection modify HavenHub connection.autoconnect yes`.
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

## 5. History (short)

- **2026-11-02/03:** first node firmware (camera BOS plume alert, LEDs, speaker chirp) and the first Pi hub.
- **2026-11-09:** dashboard replaced with the "Home Air Quality Monitor" Figma Make screens, wired to live data. The architecture changed to two boards (gas node + AQI bird) and a Flask hub. BOS was briefly dropped by a pasted design and **restored at the user's insistence**. Pi flashed and set up with `setup.sh`; the HavenHub hotspot is up.
- **2026-11-11:**
  - Debugged "no sensor data". The sensors were warming up, and the hub IP was hard-coded.
  - Tried the phone hotspot "aino phone", then went back to HavenHub.
  - Fixed BOS false alarms: frozen-change re-learn, motion rejection, 2 s confirm.
  - New alarm rule (plume + gas).
  - Square, flipped camera; plain/fullscreen buttons; whole-view BOS; lower sensitivity.
  - Blocked on getting the update onto the Pi: the Mac can't join the WPA3 hotspot. Later resolved.
  - Code pushed to GitHub. Sustained-CO escalation added to hub and node (exposure score on UL 2034 points); node compiles for XIAO_ESP32S3 core 3.3.2 with OPI PSRAM.
