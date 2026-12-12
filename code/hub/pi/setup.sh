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
# Run on the Pi:  HAVEN_PASS='<hotspot password, 8+ chars>' bash ~/haven_hub/pi/setup.sh
#   (optionally HAVEN_SSID=... too; default HavenHub). Put the same name and password in
#   wifi_secrets.h in both sketch folders (copy wifi_secrets.example.h).
# Internet for the cloud link (USB Wi-Fi adapter = wlan1; HavenHub stays on wlan0):
#   HAVEN_UPLINK_SSID="your wifi" HAVEN_UPLINK_PASS="password" bash pi/setup.sh
# Then add ~/.haven/cloud.env (see code/cloud/README.md).

set -euo pipefail
HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SSID="${HAVEN_SSID:-HavenHub}"
PASS="${HAVEN_PASS:-}"
if [ ${#PASS} -lt 8 ]; then
  echo "Set the hotspot password (8 or more characters), for example:"
  echo "  HAVEN_PASS='your-password' bash $0"
  echo "There is no built-in password: this repository is public."
  exit 1
fi
UPLINK_SSID="${HAVEN_UPLINK_SSID:-}"
UPLINK_PASS="${HAVEN_UPLINK_PASS:-}"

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

if [ -n "$UPLINK_SSID" ]; then
  echo "== Internet via the USB Wi-Fi adapter (wlan1): \"$UPLINK_SSID\""
  if ip link show wlan1 >/dev/null 2>&1; then
    sudo nmcli connection delete haven-uplink >/dev/null 2>&1 || true
    sudo nmcli connection add type wifi ifname wlan1 con-name haven-uplink autoconnect yes ssid "$UPLINK_SSID" \
      wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$UPLINK_PASS" ipv4.route-metric 50
    sudo nmcli connection up haven-uplink || echo "   Could not join $UPLINK_SSID yet; it retries on its own."
  else
    echo "   No wlan1 found: plug in the USB Wi-Fi adapter and run this again."
  fi
fi
mkdir -p ~/.haven && chmod 700 ~/.haven

# The hub screen sets the backlight (Settings > Display > Brightness) and can restart the Pi
# (Settings > About > Restart hub)
echo 'SUBSYSTEM=="backlight", ACTION=="add", RUN+="/bin/chmod 0666 /sys/class/backlight/%k/brightness"' |
  sudo tee /etc/udev/rules.d/99-haven-backlight.rules >/dev/null
sudo chmod 0666 /sys/class/backlight/*/brightness 2>/dev/null || true
echo "$USER ALL=(root) NOPASSWD: /sbin/reboot" > /tmp/haven-reboot
sudo visudo -cf /tmp/haven-reboot >/dev/null && sudo install -m 440 /tmp/haven-reboot /etc/sudoers.d/haven-reboot
rm -f /tmp/haven-reboot

echo
echo "Done. Hotspot \"$SSID\" (password $PASS) is up; the hub runs at http://10.42.0.1:5000"
echo "Logs: journalctl -u haven-hub -f      Reboot to start the kiosk."
