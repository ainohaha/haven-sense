#!/bin/bash
# Haven: copies the hub + dashboard from this Mac to the Pi and restarts the Pi.
# Double-click to run (it runs on the Mac). The Mac must be on the HavenHub Wi-Fi.
#
# Safe order: everything is packed and read on the Mac first, copied to the Pi whole, checked
# there, and only then swapped in. If anything fails, the Pi keeps the version it had.
PI=haventeam@10.42.0.1
SSHOPT=(-o ControlMaster=auto -o "ControlPath=/tmp/haven-ssh-%r@%h" -o ControlPersist=120 -o ConnectTimeout=5)
FILES=(backend/haven_hub.py backend/bos.py backend/cloud.py backend/registry.py backend/store.py backend/airflow.py backend/ventilation.py backend/outdoor.py backend/window_infer.py backend/window_advisor.py dist)
PKG="${TMPDIR:-/tmp}/haven_pi_update.tgz"
done_wait() { rm -f "$PKG" "$PKG.err"; echo; read -r -p "Press Enter to close this window" _; exit "$1"; }
fail() { echo; echo "STOPPED: $*"; echo "The Pi was not changed: it still runs the version it had."; done_wait 1; }

cd "$HOME/Documents/haven_hub" || fail "can't find ~/Documents/haven_hub on this Mac"
echo "== Haven Pi updater"
for f in "${FILES[@]}" dist/index.html; do
  [ -e "$f" ] || fail "$f is missing on this Mac (run sync_dashboard.command, or pnpm build in ~/Documents/haven_hub)"
done

echo "1/4 Packing the files on this Mac..."
if ! COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$PKG" "${FILES[@]}" 2>"$PKG.err"; then
  cat "$PKG.err"
  if grep -qiE "timed out|resource deadlock|SEEK_HOLE" "$PKG.err"; then
    echo
    echo "This Mac could not read some of the files. That usually means ~/Documents is in iCloud Drive"
    echo "and the files are only in the cloud. In Finder, right-click Documents > haven_hub > Download Now"
    echo "(or run: brctl download ~/Documents/haven_hub), wait for it to finish, then run this again."
  fi
  fail "packing failed"
fi
echo "    $(du -h "$PKG" | cut -f1) packed."

if ! nc -z -G 3 10.42.0.1 22 2>/dev/null; then
  fail "can't reach the Pi. Join the HavenHub Wi-Fi on this Mac (password havenhub123) and try again."
fi

echo "2/4 Copying to the Pi (type the Pi password if asked)..."
scp -q "${SSHOPT[@]}" "$PKG" "$PI:/tmp/haven_update.tgz" || fail "the copy to the Pi failed"

echo "3/4 Checking and installing on the Pi..."
ssh "${SSHOPT[@]}" "$PI" 'set -e
cd ~/haven_hub
rm -rf .incoming && mkdir .incoming
tar xzf /tmp/haven_update.tgz -C .incoming
test -f .incoming/dist/index.html
python3 -c "import ast, sys; [ast.parse(open(f).read(), f) for f in sys.argv[1:]]" .incoming/backend/*.py
grep -q hush_room .incoming/backend/haven_hub.py && grep -q watch_whole_view .incoming/backend/bos.py && grep -q set_backlight .incoming/backend/registry.py && grep -q "class Store" .incoming/backend/store.py && grep -q AirflowTracker .incoming/backend/airflow.py && grep -q "class Ventilation" .incoming/backend/ventilation.py && grep -q "class WindowAdvisor" .incoming/backend/window_advisor.py && grep -q "def parse_airnow" .incoming/backend/outdoor.py && grep -q "def fetch_rain" .incoming/backend/outdoor.py && grep -q "def detect_opening" .incoming/backend/window_infer.py
cp .incoming/backend/*.py backend/
~/haven/bin/python -c "import eccodes; eccodes.codes_get_api_version()" 2>/dev/null || ~/haven/bin/pip install -q --index-url https://pypi.org/simple "eccodes>=2.37" eccodeslib || echo "    (eccodes not installed: rain stays unknown, so no open-a-window advice)"
rm -rf dist.old && { [ ! -d dist ] || mv dist dist.old; } && mv .incoming/dist dist
rm -rf .incoming dist.old /tmp/haven_update.tgz
cat > permissions.sh <<"EOS"
# Run with sudo by the updater: lets the hub set the screen brightness and restart the Pi
set -e
printf "%s\n" "SUBSYSTEM==\"backlight\", ACTION==\"add\", RUN+=\"/bin/chmod 0666 /sys/class/backlight/%k/brightness\"" > /etc/udev/rules.d/99-haven-backlight.rules
chmod 0666 /sys/class/backlight/*/brightness 2>/dev/null || true
printf "%s ALL=(root) NOPASSWD: /sbin/reboot\n" "${SUDO_USER:-haventeam}" > /tmp/haven-reboot
visudo -cf /tmp/haven-reboot >/dev/null && install -m 440 /tmp/haven-reboot /etc/sudoers.d/haven-reboot
rm -f /tmp/haven-reboot
EOS
echo "    OK: new version is on the Pi"' || fail "the files did not check out on the Pi (paste this window to Claude)"

echo "4/4 Restarting the Pi (type the Pi password again if asked)..."
ssh -t "${SSHOPT[@]}" "$PI" 'sudo sh ~/haven_hub/permissions.sh || echo "(screen brightness / restart permissions not set)"; sudo reboot' 2>/dev/null
echo
echo "Done. The touchscreen comes back in about a minute with the new dashboard."
done_wait 0
