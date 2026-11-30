# Window advice: review and fixes (2026-11-30)

Review of PR #7 ("Window advice: open or close a window") against one rule from the team: **nothing on screen that is simulated, unverified or not auditable**. Site: Harvard John A. Paulson School of Engineering and Applied Sciences, Science and Engineering Complex, 150 Western Ave, Allston (42.3631, -71.1263, OpenStreetMap).

## What the PR got right (kept)

- Backend only and additive; no screens yet.
- Advice steps aside at once during any gas alarm.
- No outdoor data: never "open a window".
- A conclusion must hold 10 minutes before it shows (2 minutes for "close"), with reasons attached.

## Problems found

Checked by running the PR's tests (10 pass) and four extra probes on its code.

| # | Problem | Evidence |
|---|---|---|
| 1 | The Pi updater does not copy `outdoor.py`, `window_infer.py`, `window_advisor.py`; `haven_hub.py` imports them, so the hub would not start on the Pi after an update. | `code/Update Haven Pi.command` FILES list |
| 2 | A guessed window opening was shown as a fact (`window_open: true`) and drove "Close the window". | Probe: heating turned down at night, windows shut, room cools 1.5 °C in 15 min: "window open". Probe: people leave through an open door: "window open". |
| 3 | "Coming in from outside" was claimed with no outdoor data. | Probe: outdoor unknown, guessed opening, PM2.5 creeping up: "fine particles coming in from outside", advice "close". Cause: `toward is not False` treats unknown as yes. |
| 4 | The NOx sensor's relative index (1 = this home's usual air) was reported as NO₂, with no units. | Probe: "traffic fumes (NO2) coming in from outside (1 -> 38)". |
| 5 | Outdoor air was a model estimate (Open-Meteo / Copernicus CAMS; about 40 km cells outside Europe), recorded without its source or observation time, and not kept in history. Advice changes and manual window flags were not logged. | `outdoor.py`, `window_advisor.py` |
| 6 | Smaller: indoor limits duplicated by hand from the hub's thresholds; `POST /api/window/<room>` accepts any room; location fixed and not documented as sent to a third party; "open" shown together with "it's raining". | |

## Fixes

1. **Pi updater** copies the three files and checks them.
2. **Outdoor air: measured only.**
   - Air: EPA **AirNow** "Hourly Observations by Monitoring Site" (`/aq/data/`, still supported after the 2026-09-30 retirement of the older endpoints). PM2.5, PM10, ozone and NO₂ from the nearest monitor reporting each one within about 25 km, with its site name, agency, AQS code, distance and observation hour. Needs a free AirNow API key in `~/.haven/outdoor.env` (`AIRNOW_API_KEY=...`). No key or no recent observation: outdoor air is unknown and no "open" advice is given.
   - Weather: **National Weather Service** latest observation from the nearest station (Boston Logan, KBOS, about 10 km), with its quality-control flag: temperature, humidity, and rain in the last hour. No key; the hub identifies itself in the User-Agent as NWS asks.
   - An observation older than 3 hours is not used.
   - The site location (`HAVEN_LAT`, `HAVEN_LON`) is sent to AirNow and NWS.
3. **Window state is inferred and shown only as a check.** A fast CO₂ fall, or the room temperature moving quickly towards the outdoor temperature, gives the short prompt **"Airflow change: check for an open window"**. It never states that a window is open. A person can still say "open" or "closed" (`POST /api/window/<room>`); only then does Haven treat the window as open.
4. **"Coming in from outside" needs both facts:** a window someone marked open, and a measured outdoor value for that pollutant that is higher than indoors, with a gradual rise. Otherwise the source is "inside" (a sudden jump, or with chemical fumes or warmth) or "unknown".
5. **NOx index removed** from the outside comparison. It is a relative index, not NO₂.
6. **Audit trail:**
   - every outdoor observation is stored in the hub's history (room "outdoor");
   - each advice change is logged as a `window_advice` event with its reasons and the outdoor sources behind it;
   - each manual open/closed is logged as a `window` event.
7. **Smaller:** limits read from the hub's thresholds; unknown rooms refused; no "open" while it is raining (reason shown); units in every reason.

## Advice and messages (short)

| Advice | Message | When |
|---|---|---|
| `open` | Open a window | Indoor stuffy, fumes, humid or smoky; outdoor measured and cleaner; not raining |
| `open_brief` | Open a window for 10 min | Same, but below 5 °C or above 32 °C outside |
| `keep_closed` | Keep windows closed | Indoor needs air but outdoor measured air is poor |
| `check_window` | Airflow change: check for an open window | Sensors suggest an opening (not confirmed) |
| `close` | Close the window | A window marked open, and outdoor air is poor or pollution is coming in from outside |
| `none` | (nothing) | Anything else, any gas alarm, or outdoor air unknown |

## Still to do

- Screens (touchscreen and phone): Jessy.
- An AirNow API key on the Pi, then a live check of which monitors are used for this site.
- Calibration in a real room: how often "check for an open window" appears when no window was opened.
