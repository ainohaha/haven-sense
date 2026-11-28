# Air-quality thresholds

The limits Haven uses to say Clear, Fair, Elevated ("Needs attention") or Danger. They come from the list a Harvard air-quality researcher sent on 2026-11-26, mapped onto Haven's four levels. The code is `METRICS` in `code/hub/backend/haven_hub.py`; the screens' copy is `FALLBACK_THRESHOLDS` in `code/hub/src/kiosk/screens/sensorMeta.ts`.

A reading at or above a limit takes that level. "Danger" on a sensor alone shows as Needs attention for the room: GET OUT still needs gas seen on the camera plus a confirming sensor, or sustained carbon monoxide.

| Sensor | Fair from | Elevated from | Danger from | Basis |
|---|---|---|---|---|
| Methane (% LEL) | 1 | 5 (2,500 ppm) | 10 (5,000 ppm) | LEL of methane is about 5 % by volume; 10 % of the LEL is the OSHA workplace reference (researcher). |
| Carbon monoxide (ppm) | 9 | 35 | 70 | EPA outdoor standards 9 ppm (8 h) and 35 ppm (1 h); 70 ppm is the earliest alarm point in UL 2034 for home CO alarms. |
| CO₂, Stuffiness (ppm) | 800 | 1,000 | 5,000 | 1,000 ppm is a practical ventilation reference, not a health limit; 5,000 ppm over 8 hours is the occupational exposure limit (researcher). |
| PM2.5 (µg/m³) | 9 | 35 | 55.5 | EPA annual primary standard 9 and 24-hour standard 35 (researcher); 55.5 is where the AQI's "Unhealthy" band starts. |
| PM10 (µg/m³) | 55 | 155 | 255 | AQI "Good" ends at 54 and "Unhealthy for sensitive groups" starts at 155 (researcher); 255 is where "Unhealthy" starts. EPA's 24-hour standard is 150. |
| VOC index | 150 | 250 | 400 | Sensirion index, 100 = this home's usual air (1-500). Not a health limit; bands chosen by us. |
| NOx index | 20 | 150 | 300 | Sensirion index, 1 = usual air (1-500). Not a health limit; bands chosen by us. |
| Relative humidity (%) | below 30 or 50 to 60 | 60 | none | EPA: keep indoor humidity below 60 %, ideally 30-50 %. Humidity never sounds an alarm. |
| PM1, PM4 | not used | | | No comparable EPA standard (researcher). Still recorded. |

## Notes and open points

- **Methane % LEL is estimated.** The SEN0565 reports a ratio to its clean-air baseline. The hub maps it to % LEL through ratio 1.2 = 1 %, 1.5 = 5 %, 2.0 = 10 %, 3.0 = 20 % LEL (`ch4_lel_from_ratio`), which keeps the gas node's own alarm points. This needs calibrating against known methane concentrations.
- **NIOSH Table D1 was not read.** The researcher pointed to Table D1 of NIOSH HHE report 2023-0027-3417 for CO₂ and CO. The PDF could not be fetched from this environment, so the CO limits above are unchanged from before (EPA and UL 2034). Compare them with Table D1 and change them if the researcher prefers those values.
- **VOC and NOx have no health basis yet.** Sensirion's indices are relative to each sensor's own recent air (a 24-hour moving average for VOC), so a fixed band means "unusual for this home", not a concentration. The researcher was unsure about these too.
- **Fair limits that are not from the researcher's list:** CO₂ 800 and methane 1 % LEL (early warnings), PM2.5 Danger 55.5 and PM10 Danger 255 (AQI).

## Sources

- EPA NAAQS table: https://www.epa.gov/criteria-air-pollutants/naaqs-table
- EPA AQI technical assistance document (2018) and the 2024 PM AQI fact sheet: https://www.airnow.gov/sites/default/files/2020-05/aqi-technical-assistance-document-sept2018.pdf, https://www.epa.gov/system/files/documents/2024-02/pm-naaqs-air-quality-index-fact-sheet.pdf
- Sensirion SGP41 datasheet: https://sensirion.com/media/documents/5FE8673C/61E96F50/Sensirion_Gas_Sensors_Datasheet_SGP41.pdf
- NIOSH HHE 2023-0027-3417 (Table D1): https://www.cdc.gov/niosh/hhe/reports/pdfs/2023-0027-3417.pdf
- EPA, biological contaminants and indoor air quality (humidity): https://www.epa.gov/indoor-air-quality-iaq/biological-contaminants-and-indoor-air-quality
