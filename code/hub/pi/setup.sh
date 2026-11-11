#!/bin/bash
# Haven hub setup for Raspberry Pi OS (64-bit, desktop image; Bookworm or Trixie).
#
# Before running:
#   - Copy the whole haven_hub folder (with dist/) to the Pi as ~/haven_hub, e.g. unzip
#     haven_hub_pi.zip in the home folder, or from the laptop:
#       rsync -av --exclude node_modules ~/Documents/haven_hub/ <user>@<pi>.local:~/haven_hub/
#   - Set the Wi-Fi country (Raspberry Pi Imager settings, or raspi-config > Localisation >
#     WLAN Country), otherwise the hotspot may refuse to start.
#   - The Pi needs internet for apt and pip (home Wi-Fi or Ethernet). The hotspot takes over
#     wlan0 in the LAST step, so run this from the Pi's own terminal, not over Wi-Fi SSH.
#
# Run on the Pi:  bash ~/haven_hub/pi/setup.sh
# Change the network with:  HAVEN_SSID=... HAVEN_PASS=... bash pi/setup.sh
# (then update WIFI_SSID / WIFI_PASS in haven_gas_node.ino and haven_aqi_unit.ino to match)

set -euo pipefail
HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SSID="${HAVEN_SSID:-HavenHub}"
PASS="${HAVEN_PASS:-havenhub123}"

VENV="$HOME/haven"

echo "== 1/4 Python: OpenCV + NumPy (apt, for plume detection) and a venv with Flask ($VENV)"
sudo apt-get update
sudo apt-get install -y python3-venv python3-opencv python3-numpy curl
python3 -m venv --system-site-packages "$VENV"   # sees apt's OpenCV/NumPy
"$VENV/bin/pip" install -r "$HUB_DIR/backend/requirements.txt"

echo "== 2/4 Hub backend service (starts on boot)"
sudo tee /etc/systemd/system/haven-hub.service >/dev/null <<EOF
[Unit]
Description=Haven hub backend
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$HUB_DIR/backend
ExecStart=$VENV/bin/python $HUB_DIR/backend/haven_hub.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now haven-hub

echo "== 3/4 Full-screen dashboard on login"
chmod +x "$HUB_DIR/pi/kiosk.sh"
# labwc (current Bookworm default)
mkdir -p ~/.config/labwc
touch ~/.config/labwc/autostart
grep -q kiosk.sh ~/.config/labwc/autostart || echo "$HUB_DIR/pi/kiosk.sh &" >> ~/.config/labwc/autostart
# wayfire (older Bookworm images)
if [ -f ~/.config/wayfire.ini ] && ! grep -q kiosk.sh ~/.config/wayfire.ini; then
  grep -q '^\[autostart\]' ~/.config/wayfire.ini || printf '\n[autostart]\n' >> ~/.config/wayfire.ini
  sed -i "/^\[autostart\]/a haven = $HUB_DIR/pi/kiosk.sh" ~/.config/wayfire.ini
fi
# X11 sessions (kiosk.sh exits if a kiosk is already running, so overlaps are harmless)
mkdir -p ~/.config/autostart
cat > ~/.config/autostart/haven-kiosk.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Haven kiosk
Exec=$HUB_DIR/pi/kiosk.sh
EOF
sudo raspi-config nonint do_blanking 1 2>/dev/null || true   # keep the screen on

echo "== 4/4 Wi-Fi hotspot \"$SSID\" at 10.42.0.1"
sudo nmcli connection delete "$SSID" >/dev/null 2>&1 || true
sudo nmcli connection add type wifi ifname wlan0 con-name "$SSID" autoconnect yes ssid "$SSID" \
  802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 \
  ipv4.method shared ipv4.addresses 10.42.0.1/24 \
  wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.group ccmp \
  wifi-sec.pmf disable wifi-sec.psk "$PASS" connection.autoconnect-priority 100   # pmf off: Macs/iPhones loop on the password otherwise
sudo nmcli connection up "$SSID"

echo
echo "Done. Hotspot \"$SSID\" (password $PASS) is up; the hub runs at http://10.42.0.1:5000"
echo "Logs: journalctl -u haven-hub -f      Reboot to start the kiosk."
