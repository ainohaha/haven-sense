#!/bin/bash
# Opens the dashboard full-screen on the Pi touchscreen once the hub backend answers.
# Screen mounted upside down or sideways: put TRANSFORM=180 (or 90, 270, normal) in
# ~/.haven/screen.env, optionally OUTPUT=HDMI-A-1. The rotation is applied here, and checked
# again every 10 s, because the desktop can reset it at start-up. Flip the touch input
# separately (udev LIBINPUT_CALIBRATION_MATRIX, see code/hub/pi/setup.sh).
URL="http://localhost:5000/?kiosk"

pgrep -f -- "--kiosk.*localhost:5000" >/dev/null && exit 0

screen_transform() {
  local out want now
  want="$1"
  out="${OUTPUT:-$(wlr-randr 2>/dev/null | awk '/^[^ ]/{print $1; exit}')}"
  [ -n "$out" ] || return 1
  now="$(wlr-randr 2>/dev/null | awk -v o="$out" '/^[^ ]/{cur=$1} cur==o && /Transform:/{print $2; exit}')"
  [ "$now" = "$want" ] && return 0
  wlr-randr --output "$out" --transform "$want" 2>/dev/null
}

if [ -f "$HOME/.haven/screen.env" ] && command -v wlr-randr >/dev/null; then
  . "$HOME/.haven/screen.env"
  if [ -n "${TRANSFORM:-}" ]; then
    ( while true; do screen_transform "$TRANSFORM"; sleep 10; done ) &
  fi
fi

for _ in $(seq 60); do
  curl -fs -o /dev/null http://localhost:5000/api/state && break
  sleep 1
done
BROWSER="$(command -v chromium-browser || command -v chromium)"
exec "$BROWSER" --kiosk --noerrdialogs --disable-infobars --no-first-run \
  --disable-session-crashed-bubble --disable-pinch --overscroll-history-navigation=0 \
  --password-store=basic "$URL"
