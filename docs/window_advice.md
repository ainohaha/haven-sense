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

## Fixes (done on this branch)

1. **Pi updater** copies the three files and checks them.
2. **Outdoor data: measured only, within 2 miles (3.2 km) of SEAS.** Nothing farther away and nothing older than 3 hours is used. Each value keeps its source, method, site or sensor, agency, distance and the time it was measured.

   | Source | What | Key | Notes |
   |---|---|---|---|
   | EPA AirNow, "Hourly Observations by Monitoring Site" (`/aq/data/`, still supported after the 2026-09-30 retirement of six older endpoints) | PM2.5 (NowCast), PM10, ozone, NO₂ from regulatory monitors in range | `AIRNOW_API_KEY` (free, docs.airnowapi.org) | Likely nearest: MassDEP Boston - Kenmore Square, about 1.8 mi (PM2.5, NO₂ listed in MassDEP's 2021 report; confirm with a key) |
   | PurpleAir API v1 | PM2.5 only, outdoor sensors in range, used only when no AirNow monitor has PM2.5 in range | `PURPLEAIR_API_KEY` (paid points, develop.purpleair.com) | Corrected with EPA's US-wide equation, PM2.5 = 0.524 × PA(cf_1, mean of channels A and B) − 0.0862 × RH + 5.75 (Barkjohn et al. 2021, AMT 14, 4617, Eq. 10); used only when channels A and B differ by < 5 µg/m³ or < 61 % (the paper's rule). The equation was fitted on 24 h averages and EPA's smoke map now uses a newer correction, so PurpleAir values are labelled as corrected sensor data. PurpleAir PM10 is not used (no EPA correction). |
   | Synoptic (MesoWest networks), `stations/latest` | Air temperature, humidity, rain in the last hour from the nearest station in range | `SYNOPTIC_TOKEN` (generated from a Synoptic API key; 14-day trial, then paid) | Synoptic's range check removes implausible values |

   Keys go in `~/.haven/outdoor.env` on the Pi (`KEY=value` lines) or in the environment. A source without a key is skipped and listed in the advice's `outdoor_error`. The site location is sent to the three services.
3. **Window state is inferred and shown only as a check.** A fast CO₂ fall, or the room temperature moving quickly towards the measured outdoor temperature, gives **"Airflow change: check for an open window"** (shown up to 30 minutes after the change). It never states that a window is open. A person can mark a window open or closed (`POST /api/window/<room>`, logged); only then does Haven treat it as open.
4. **"Coming in from outside" needs both facts:** a window someone marked open, and a measured outdoor value for that pollutant (within 2 miles) higher than indoors, with a gradual rise since it was opened. Otherwise the source is "inside" (a sudden jump, or with chemical fumes or warmth) or "unknown".
5. **NOx index removed** from the outside comparison. It is a relative index, not NO₂.
6. **Audit trail:**
   - every outdoor observation is stored in the hub's history (room "outdoor", one device per source and site);
   - each change of advice is logged as a `window_advice` event with its reasons and the sources of every outdoor value;
   - each manual open or closed is logged as a `window` event.
   - Both events appear in History.
7. **Smaller:**
   - limits read from the hub's thresholds;
   - unknown rooms refused (404);
   - no "open" while it is raining (reason shown);
   - units in every reason.
8. **Bug fixed in the opening detector:** it dated an opening to the highest CO₂ reading in the last 30 minutes, which on a flat, noisy plateau could be half an hour early. It now dates it to the end of the plateau just before the fast fall.

## Advice and messages (short)

| Advice | Message | When |
|---|---|---|
| `open` | Open a window | Indoor stuffy, fumes, humid or smoky; outdoor measured and cleaner; not raining |
| `open_brief` | Open a window for 10 min | Same, but below 5 °C or above 32 °C outside (Synoptic) |
| `keep_closed` | Keep windows closed | Indoor needs air but outdoor measured air is poor |
| `check_window` | Airflow change: check for an open window | Sensors suggest an opening (not confirmed) |
| `close` | Close the window | A window marked open, and outdoor air is poor or pollution is coming in from outside |
| `none` | (nothing) | Anything else, any gas alarm, or no outdoor air measured within 2 miles |

## Tests

`code/hub/backend/test_window.py`, 23 tests, all passing with the same noise every run.

| Area | Tests |
|---|---|
| Advice | stuffy plus clean outside gives "open"; cold gives "open for 10 min"; poor outdoor air gives "keep closed"; nothing measured, or weather only, never gives "open"; rain blocks "open" |
| Window check | an airflow change gives only "check for an open window"; a heating setback is never "close"; a guessed opening never claims "from outside" |
| Marked open | a mark shows at once; marked open with smoke coming in gives "close", with the spread to the next room; marked open with poor outdoor air gives "close"; marked open with outdoor unknown gives no "outside" |
| Sources | the NOx index is never compared with NO₂; cooking counts as inside |
| Safety and input | a gas alarm hides the advice at once; an unknown room gets 404 |
| Outdoor parsers | AirNow (radius, -999, stale, nearest); PurpleAir (EPA equation, channel check, indoor and far sensors); AirNow takes precedence over PurpleAir; Synoptic (nearest station, stale); missing keys are reported, not guessed |

## Still to do

- Screens (touchscreen and phone): Jessy.
- Keys on the Pi (AirNow, PurpleAir, Synoptic), then a live check of which monitor, sensor and station are used for SEAS, recorded here.
- Calibration in a real room: how often "check for an open window" appears when no window was opened.
