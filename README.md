# Haven Sense

Home gas and air-safety system (Harvard phygital project):
- a camera gas node: XIAO ESP32S3 Sense with CO and methane sensors and BOS camera plume detection
- a detachable air-quality "bird": XIAO ESP32S3 + SEN66
- a Raspberry Pi 5 hub with a touchscreen dashboard

Start with **[START_HERE_Haven_project_summary.md](START_HERE_Haven_project_summary.md)** for the architecture, decisions and current status.

| Folder | Contents |
|---|---|
| `code/arduino/` | `haven_gas_node.ino`, `haven_aqi_unit.ino` |
| `code/hub/backend/` | Flask hub (`haven_hub.py`), BOS detector (`bos.py`), board simulator |
| `code/hub/src/` | React dashboard source |
| `code/hub/pi/` | Pi install and kiosk scripts |
| `Haven_transcript.md` | Development chat log |
