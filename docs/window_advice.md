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
   | EPA AirNow, "Hourly Observations by Monitoring Site" (`/aq/data/`, still supported after the 2026-09-30 retirement of six older endpoints) | PM2.5 (NowCast), PM10, ozone, NO₂ from regulatory monitors in range | `AIRNOW_API_KEY` (free, docs.airnowapi.org) | The only monitor in range: MassDEP Boston - Kenmore Sq, 2.83 km (1.76 mi), PM2.5 and NO₂ (live check below) |
   | PurpleAir API v1 | PM2.5 only, outdoor sensors in range, used only when no AirNow monitor has PM2.5 in range | `PURPLEAIR_API_KEY` (paid points, develop.purpleair.com) | Corrected with EPA's US-wide equation, PM2.5 = 0.524 × PA(cf_1, mean of channels A and B) − 0.0862 × RH + 5.75 (Barkjohn et al. 2021, AMT 14, 4617, Eq. 10); used only when channels A and B differ by < 5 µg/m³ or < 61 % (the paper's rule). The equation was fitted on 24 h averages and EPA's smoke map now uses a newer correction, so PurpleAir values are labelled as corrected sensor data. PurpleAir PM10 is not used (no EPA correction). |
   | Synoptic (MesoWest networks), `stations/latest` | Air temperature and humidity from the nearest station in range | `SYNOPTIC_TOKEN` (generated from a Synoptic API key; 14-day trial, then paid) | Synoptic's range check removes implausible values |
   | NOAA MRMS (Multi-Radar Multi-Sensor), `PrecipRate`, from NOAA's open data on AWS (`noaa-mrms-pds`) | Rain: radar precipitation rate at the surface, mm/h | none | A new national file every 2 min on a 0.01° grid (about 1.1 × 0.8 km here); SEAS's cell centre is 0.24 km from the site. Rain = any rate above 0 in that cell or the 8 around it (about 3.3 × 2.5 km, inside the radius). Units and the codes -1 (missing) and -3 (no radar coverage) from NSSL's MRMS GRIB2 table. Snow counts too. Each file is about 1.3 MB, so it is fetched only while rain could change the advice (a stuffy room or a window marked open), every 2 min. Read with `eccodes` (`pip install eccodes`; ARM64 wheels for Python 3.11 and 3.13 exist). |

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
   - rain from NOAA radar (MRMS), erring towards a closed window: rain, or no radar reading in the last 10 minutes, means no "open"; rain with a window marked open means "close". Exception: when the room is at the hub's Danger level for CO₂ (5000 ppm), VOC (index 400) or PM2.5 (55.5 µg/m³), fresh air wins over rain (the reason says so). CO and methane are handled by the gas alarm, which the advice already steps aside for;
   - units in every reason.
8. **Bug fixed in the opening detector:** it dated an opening to the highest CO₂ reading in the last 30 minutes, which on a flat, noisy plateau could be half an hour early. It now dates it to the end of the plateau just before the fast fall.

## Advice and messages (short)

| Advice | Message | When |
|---|---|---|
| `open` | Open a window | Indoor stuffy, fumes, humid or smoky; outdoor measured and cleaner; radar shows no rain (or the room is at the danger level) |
| `open_brief` | Open a window for 10 min | Same, but below 5 °C (41 °F) or above 32 °C (89.6 °F) outside (Synoptic) |
| `keep_closed` | Keep windows closed | Indoor needs air but outdoor measured air is poor |
| `check_window` | Airflow change: check for an open window | Sensors suggest an opening (not confirmed) |
| `close` | Close the window | A window marked open, and outdoor air is poor, pollution is coming in from outside, or the radar shows rain (unless the room is at the danger level) |
| `none` | (nothing) | Anything else, any gas alarm, or no outdoor air measured within 2 miles |

## Room light on the nest (2026-11-30)

The room light (two RGB modules) is wired to the nest, the air-quality unit's XIAO on the breadboard, not to the bird (the gas node with the camera, CO and methane). The hub's reply to every registered device in a room carries the room's `"alarm"` (0 clear, 1 attention, 2 danger) and `"win"`: 1 for "open a window" (or "for 10 min"), 2 for "close the window", 0 otherwise. The nest (`code/arduino/haven_aqi_unit/`) shows them on R D6, G D3, B D1, with the second module on R D2, G D7 and blue shared on D1. Alarms always win; a window colour is shown only while the room is clear and the hub is reachable (`code/arduino/haven_aqi_unit/led_state.h`):

| State | Light |
|---|---|
| Any sensor in the room at its danger level (CO2, PM2.5, VOC, CO, methane...), or GET OUT | red |
| Any sensor at its attention level (and none at danger) | amber |
| Clear, open a window | blue |
| Clear, close the window | purple |
| Clear, otherwise | green |
| Hub not reachable for 15 s | green with a short dark blink every 2 s |

The light uses the hub's `"light"` level: the worst sensor in the room as it is. The room's `"alarm"` (the siren and the hub's GET OUT screen) keeps the rule that one signal on its own is never GET OUT, so a single reading at its danger level is red on the light but "Needs attention" on the hub. A nest with an older hub, which sends no `"light"`, falls back to `"alarm"`.

The nest has no gas sensors, so without the hub it does not know the room's state. The team chose the blinking green for that case (same pattern as the bird's fallback); it is a "no hub" signal, not a verified all-clear. The bird keeps its own alarm and sound without the hub. The bird has no LED fitted (its LED pins are set to -1).

Tested on a laptop by `code/arduino/tests/test_led_state.py`; the hub side by `test_gas_node_led_gets_the_window_advice` (gas node and nest replies).

## Nest sensor start-up (SEN6x datasheet v1.0, Oct 2026)

The nest sends a reading as `"warming"` (the hub shows "Warming up" and keeps nothing in the history) until the sensor's documented start-up time has passed. It sends it as `null` when the sensor answers with its "unknown" code after that. The times restart whenever measurement restarts (power-on, reset, or a re-initialised sensor).

| Reading | Rule | Source |
|---|---|---|
| PM1, PM2.5, PM4, PM10 | warming for 30 s after measurement starts | Table 2: start-up time 30 s, "until a stable measurement is obtained" |
| RH, temperature, CO2 | warming only while still unknown in those first 30 s (CO2 is unknown for up to 6 s) | Table 34 |
| VOC index | shown once the rest is live (team choice); warming while outside 1 to 500 during the first 1 h, `null` after | Table 4: range 1 to 500; within specification after < 1 h |
| NOx index | shown once the rest is live (team choice); warming while outside 1 to 500 during the first 6 h, `null` after | Table 4: range 1 to 500; within specification after < 6 h |
| Any field | the unknown codes 0xFFFF / 0x7FFF (PM 6553.5, RH 327.67, T 163.835, VOC/NOx 3276.7, CO2 65535) are never readings; the hub drops them too | Table 34 |

So for their first 1 h (VOC) and 6 h (NOx) the indices are shown although they are not yet within Sensirion's specification. Not done yet: CO2 accuracy needs a forced recalibration or 2 days of operation with ~400 ppm air (Section 1.5.1), and the sensor's error flags (Read Device Status, Section 4.8.19) are not read.

## Temperature units (2026-11-30)

Temperatures are measured, stored, compared and kept in the audit trail in °C, as the sensors and Synoptic report them (each stored outdoor observation carries its unit). The hub and the phone app show them in °F: the room pages' climate line and the advice reasons ("cold outside: 27 °F (Allston, 1.1 km, 2 PM)"), converted with F = C × 9/5 + 32.

## Tests

`code/hub/backend/test_window.py`, 39 tests, all passing with the same noise every run.

| Area | Tests |
|---|---|
| Advice | stuffy plus clean outside gives "open"; cold gives "open for 10 min"; poor outdoor air gives "keep closed"; nothing measured, or weather only, never gives "open"; rain, or rain not known, blocks "open"; marked open plus rain gives "close"; danger level inside opens despite rain and keeps a marked window open; the radar is only downloaded when rain matters |
| Window check | an airflow change gives only "check for an open window"; a heating setback is never "close"; a guessed opening never claims "from outside" |
| Marked open | a mark shows at once; marked open with smoke coming in gives "close", with the spread to the next room; marked open with poor outdoor air gives "close"; marked open with outdoor unknown gives no "outside" |
| Sources | the NOx index is never compared with NO₂; cooking counts as inside |
| Safety and input | a gas alarm hides the advice at once; an unknown room gets 404 |
| Outdoor parsers | AirNow (radius, -999, stale, nearest); PurpleAir (EPA equation, channel check, indoor and far sensors); AirNow takes precedence over PurpleAir; Synoptic (nearest station, stale); missing keys are reported, not guessed; live answer shapes from 2026-11-30 |
| Radar rain | newest file within 10 min from the bucket listing; rain in a neighbouring cell counts; no coverage or missing at the site, or an old file, is "unknown", not "dry"; download and decoder errors reported; a real MRMS file (2026-11-30 03:56 UTC, cropped to the 11 × 11 cells around SEAS) decodes; `/api/rain` reuses a reading under 2 min old and `/api/rain/check` logs what people see next to the radar |

## Live check for SEAS (2026-11-30)

Run on 2026-11-30 at 03:44 UTC (22:44 EST on 29 Nov) with all three keys set: `outdoor.fetch(time.time())` for 42.3631, -71.1263, radius 2 miles (3.22 km). The raw answers (keys redacted) were compared with `parse_airnow`, `parse_purpleair` and `parse_synoptic`.

### Field names and units

No differences from what the code assumes. Notes:

- AirNow: `Parameter` is "PM2.5" (the parser removes the dot), `Unit` is "UG/M3" or "PPB", times in `UTC` as "YYYY-MM-DDTHH:00". The newest hour can have a NowCast `Value` while `RawConcentration` is still -999; the parser keeps the NowCast and leaves `raw_1h` empty. The parser does not compare `Unit` with the expected unit; all units matched here.
- PurpleAir: `sensor_index` comes back as the first field even though it is not requested; the parser relies on that. `humidity` is null on some sensors; those sensors are skipped (the EPA equation needs RH).
- Synoptic: `air_temp` in Celsius and `relative_humidity` in %, as requested with `units=metric`. The station's `DISTANCE` field is in miles (1.44 for 2.31 km); the parser ignores it and computes its own distance.

A test with trimmed copies of these answers was added (`test_live_answer_shapes_2026_11_30`), so a format change will fail it.

### What is used

| Value | Source | Site | Agency or network | Distance | Measured (UTC) | Value |
|---|---|---|---|---|---|---|
| PM2.5 | AirNow | Boston - Kenmore Sq (AQS 250250002) | Massachusetts Dept. of Environmental Protection | 2.83 km (1.76 mi) | 03:00 | 7.3 µg/m³ NowCast, AQI 41 |
| NO₂ | AirNow | Boston - Kenmore Sq | same | 2.83 km | 02:00 | 13 ppb |
| Temperature | Synoptic | D7355, "DW7355 Watertown" | network 65, APRSWXNET/CWOP (citizen weather stations) | 2.31 km (1.44 mi) | 03:30 | 7.2 °C |
| Humidity | Synoptic | D7355 | same | 2.31 km | 03:30 | 84 % |

**AirNow monitors within 2 miles:** one, Boston - Kenmore Sq (MassDEP, 2.83 km). Over the last 24 hours it reported only PM2.5 (25 of 25 hours) and NO₂ (22 of 25 hours). No other AirNow monitor is in range. At 03:44 UTC the 03:00 NO₂ hour was not yet posted, so NO₂ came from 02:00. AirNow is hourly and posts with a delay, so a missing latest hour may be a posting delay rather than the monitor being offline.

**PurpleAir:** not asked during `fetch`, because AirNow had PM2.5 in range (as designed). Queried separately: 30 outdoor sensors in the search box, 24 within 2 miles. If AirNow PM2.5 were missing, the parser would use sensor 302013 ("O18", 0.46 km), A/B check passed (12.0 and 13.8 µg/m³, 14 %), corrected PM2.5 7.2 µg/m³, which agrees with Kenmore's 7.3. The nearest sensor is 301975 ("O23", 0.44 km; A/B check passed, 8.8 and 15.2 µg/m³, 53 % < 61 %), but sensors less than 0.05 km apart count as equally near and the newer reading wins, so O18 was chosen.

**Synoptic:** one station in range, D7355 (CWOP). It reports temperature and humidity, and rain only as totals over 24 h and since midnight (no 1-hour total). Haven does not use its rain.

### Still unknown

- PM10 and ozone: no AirNow monitor within 2 miles reports them. Not needed for now (team decision, 2026-11-30): they are no longer listed as missing, and are used only if a monitor in range reports them.
- Rain: no station within 2 miles reports a 1-hour rain total. A search of 5 miles (2026-11-30) found D7355 (daily totals only), MUDM3 (HADS, 3.1 km, running total), F2140 and F9998 (CWOP, 3.4 and 3.8 km), and a Northeastern University gauge (0518W, 4.4 km) that read 542 mm since midnight while every gauge around it read 0, unflagged. **Rain now comes from NOAA radar instead** (see below).

### Radar rain check (2026-11-30)

- Live: `fetch_rain()` at 04:11 UTC took 1.2 s; newest file `MRMS_PrecipRate_00.00_20261130-040800` (3 min old); SEAS's cell 42.365, -71.125, 0.24 km away; 0 mm/h in all 9 cells.
- Lookup checked on 4 cells where it was raining elsewhere in the US (2.1 to 5.3 mm/h): the same value and cell as eccodes' own nearest-point search, and all read as rain.
- Not yet seen at SEAS: a rainy day. The first one is worth checking against what people see outside.

**On the Pi (2026-11-30, 05:44 UTC):** after the Pi got internet (USB Wi-Fi, AIC8800 driver) and its clock synchronised, `/api/window` showed every source with no errors: PM2.5 7.8 µg/m³ (NowCast, AQI 43) and NO₂ 11 ppb (AQI 10) from Kenmore Sq, 2.83 km; temperature 7.8 °C and humidity 88 % from D7355, 2.31 km; rain 0 mm/h from the MRMS cell 0.24 km away (file 05:40 UTC). NO₂ was 1.7 h old (AirNow posting delay, inside the 3 h limit). ecCodes on the Pi: the binary library comes in `eccodeslib`; install from PyPI (`--index-url https://pypi.org/simple "eccodes>=2.37" eccodeslib`) without `--force-reinstall`, so the venv keeps the system NumPy that OpenCV (plume detection) was built against.

**Clock check:** every reply from AirNow, PurpleAir, Synoptic and NOAA carries the server's time (HTTP `Date`). If this computer's clock differs by more than 5 minutes, outdoor data and radar are refused with the reason (for example "this computer's clock is 19.9 days slow"). Found on the Pi on 2026-11-30: with no internet it ran about 20 days slow, and would otherwise have read 20-day-old radar as current.

**Checking the radar against reality (first rainy day):**
- `GET /api/rain` gives the radar reading for the site now (fetched if the last one is over 2 min old): `raining` (true, false, or null when not known), the rate, the file and the cell.
- `POST /api/rain/check` with `{"raining": true}` or `{"raining": false}` (what a person sees outside, optionally `"by"`) logs a `rain_check` event next to the radar reading at that moment, with `agree` true or false. It shows in History ("Rain check", or "Rain check: radar disagrees").
- A few checks across the day (start of rain, steady rain, drizzle, after it stops) show where radar and the ground disagree.

The advice therefore rests on PM2.5 and NO₂ (Kenmore Sq) and temperature and humidity (D7355).

## Still to do

- Screens (touchscreen and phone): Jessy.
- Keys on the Pi (AirNow, PurpleAir, Synoptic). The live check above was run from a cloud session; repeat it once on the Pi.
- Rain: the first rainy day at SEAS, check the radar reading against the view outside. Install `eccodes` on the Pi (the updater tries; without it rain is unknown, so no "open" advice).
- Calibration in a real room: how often "check for an open window" appears when no window was opened.
