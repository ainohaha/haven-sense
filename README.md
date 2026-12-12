# Haven Sense

Home gas and air-safety system (Harvard phygital project):
- a camera gas node: XIAO ESP32S3 Sense with CO and methane sensors and BOS camera plume detection
- a detachable air-quality "bird": XIAO ESP32S3 + SEN66
- a Raspberry Pi 5 hub with a touchscreen dashboard

Start with **[START_HERE_Haven_project_summary.md](START_HERE_Haven_project_summary.md)** for the architecture, decisions and current status.

| Folder | Contents |
|---|---|
| `code/arduino/haven_gas_node/` | Gas node (the bird) sketch: `haven_gas_node.ino`, fallback detector `bos_node.h`, canary sounds `canary_audio.h` |
| `code/arduino/haven_aqi_unit/` | Air-quality unit (the nest) sketch: `haven_aqi_unit.ino`, room light colours `led_state.h` |
| `code/arduino/` | `make_canary_audio.py` (+ `audio_src/`), `tests/` (node detector on a laptop) |
| `code/hub/backend/` | Flask hub (`haven_hub.py`), BOS detector (`bos.py`), cloud link (`cloud.py`), simulator and BOS test tools |
| `code/hub/src/`, `code/hub/public/` | React dashboard and phone app ([code/hub/README.md](code/hub/README.md)) |
| `code/hub/pi/` | Pi install and kiosk scripts |
| `code/cloud/` | Supabase schema, phone-alert function, setup ([code/cloud/README.md](code/cloud/README.md)) |
| `Haven_transcript.md` | Development chat log |
