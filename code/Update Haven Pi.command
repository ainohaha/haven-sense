#!/bin/bash
# Haven: copies the hub + dashboard from this Mac to the Pi and restarts the Pi.
# Double-click to run (it runs on the Mac). The Mac must be on the HavenHub Wi-Fi.
PI=haventeam@10.42.0.1
SSHOPT=(-o ControlMaster=auto -o "ControlPath=/tmp/haven-ssh-%r@%h" -o ControlPersist=60 -o ConnectTimeout=5)
done_wait() { echo; read -r -p "Press Enter to close this window" _; exit "$1"; }

cd "$HOME/Documents/haven_hub" || { echo "Can't find ~/Documents/haven_hub on this Mac."; done_wait 1; }
echo "== Haven Pi updater"
if ! nc -z -G 3 10.42.0.1 22 2>/dev/null; then
  echo "Can't reach the Pi. Join the HavenHub Wi-Fi on this Mac (password havenhub123) and try again."
  done_wait 1
fi

echo "1/3 Copying the hub and dashboard (type the Pi password if asked)..."
COPYFILE_DISABLE=1 tar --no-mac-metadata -czf - backend/haven_hub.py backend/bos.py backend/cloud.py dist \
  | ssh "${SSHOPT[@]}" "$PI" 'cd ~/haven_hub && rm -rf dist && tar xzf - 2>/dev/null; ls dist/index.html >/dev/null' \
  || { echo "Copy FAILED (see the message above)."; done_wait 1; }

echo "2/3 Checking the Pi has the new version..."
if ssh "${SSHOPT[@]}" "$PI" 'grep -q watch_whole_view ~/haven_hub/backend/bos.py && grep -q raw_viewers ~/haven_hub/backend/haven_hub.py && grep -q CO_DOSE_POINTS ~/haven_hub/backend/haven_hub.py && grep -q hush_room ~/haven_hub/backend/haven_hub.py && test -f ~/haven_hub/backend/cloud.py'; then
  echo "    OK: new version is on the Pi"
else
  echo "    The files didn't land. Paste this window to Claude."; done_wait 1
fi

echo "3/3 Restarting the Pi (type the Pi password again if asked)..."
ssh -t "${SSHOPT[@]}" "$PI" 'sudo reboot' 2>/dev/null
echo
echo "Done. The touchscreen comes back in about a minute with the new dashboard."
done_wait 0
