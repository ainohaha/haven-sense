#!/bin/bash
# Opens the dashboard full-screen on the Pi touchscreen once the hub backend answers.
URL="http://localhost:5000/?kiosk"

pgrep -f -- "--kiosk.*localhost:5000" >/dev/null && exit 0
for _ in $(seq 60); do
  curl -fs -o /dev/null http://localhost:5000/api/state && break
  sleep 1
done
BROWSER="$(command -v chromium-browser || command -v chromium)"
exec "$BROWSER" --kiosk --noerrdialogs --disable-infobars --no-first-run \
  --disable-session-crashed-bubble --disable-pinch --overscroll-history-navigation=0 \
  --password-store=basic "$URL"
