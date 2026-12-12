#!/bin/bash
# Haven: sync this Mac with the GitHub repo, both ways. Double-click on the Mac.
#
# First time only, in Terminal:
#   git clone https://github.com/ainohaha/haven-sense.git ~/Documents/haven-sense
# then double-click ~/Documents/haven-sense/code/mac/sync_dashboard.command
#
#   1. Updates the repo copy (main) and backs up the Mac folders to ~/Documents/haven_backup_<date>.tgz
#   2. Repo -> Mac: the newest hub backend, dashboard source, phone-app files, Pi scripts,
#      gas node sketch (3 files) and AQI sketch; "Update Haven Pi.command" goes to the Desktop
#   3. Builds the dashboard on the Mac (pnpm install + pnpm build), which also checks it
#   4. Mac -> repo: the build files only the Mac has (index.html, src/main.tsx, vite config,
#      tsconfig, lockfile, public/assets, fonts, ...). Never .env files, node_modules or builds.
#   5. Commits those to the branch "mac-dashboard-files", pushes it, and opens the pull request page
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
HUB="$HOME/Documents/haven_hub"
ARD="$HOME/Documents/Arduino"
BRANCH=mac-dashboard-files
GH=https://github.com/ainohaha/haven-sense

done_wait() { echo; read -r -p "Press Enter to close this window" _ || true; exit "${1:-0}"; }
BK=""
fail() {
  echo; echo "STOPPED: $*"
  if [ -n "$BK" ]; then echo "Nothing was pushed. Your Mac folders were backed up first: $BK"
  else echo "Nothing was changed or pushed."; fi
  done_wait 1
}
step() { echo; echo "== $*"; }
trap 'fail "a command failed (see the lines above)"' ERR

echo "Haven Mac <-> repo sync"
[ -d "$HUB" ] || fail "can't find $HUB on this Mac"
[ -d "$REPO/.git" ] || fail "$REPO is not a git clone; see the first lines of this file"
command -v rsync >/dev/null || fail "rsync is missing"

# ---------------------------------------------------------------- 1
step "1/5 Updating the repo and backing up the Mac folders"
if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
  git -C "$REPO" status --short
  fail "the repo copy at $REPO has local changes; commit or discard them first"
fi
git -C "$REPO" fetch -q origin
git -C "$REPO" checkout -q main
git -C "$REPO" merge -q --ff-only origin/main
BK="$HOME/Documents/haven_backup_$(date +%Y%m%d_%H%M%S).tgz"
tar --exclude node_modules --exclude 'dist*' -czf "$BK" -C "$HOME/Documents" haven_hub \
  $( [ -d "$ARD/haven_gas_node" ] && echo Arduino/haven_gas_node ) $( [ -d "$ARD/haven_aqi_unit" ] && echo Arduino/haven_aqi_unit )
echo "Backup: $BK"

# ---------------------------------------------------------------- 2
step "2/5 Repo -> Mac (newest code)"
rsync -a --exclude __pycache__ --exclude .pytest_cache "$REPO/code/hub/backend/" "$HUB/backend/"
rsync -a "$REPO/code/hub/src/" "$HUB/src/"
rsync -a "$REPO/code/hub/public/" "$HUB/public/"
rsync -a "$REPO/code/hub/pi/" "$HUB/pi/"
cp "$REPO/code/hub/package.json" "$HUB/package.json"
cp "$REPO/code/Update Haven Pi.command" "$HOME/Desktop/Update Haven Pi.command"
chmod +x "$HOME/Desktop/Update Haven Pi.command"
mkdir -p "$ARD/haven_gas_node" "$ARD/haven_aqi_unit"
rsync -a "$REPO/code/arduino/haven_gas_node/" "$ARD/haven_gas_node/"
rsync -a "$REPO/code/arduino/haven_aqi_unit/" "$ARD/haven_aqi_unit/"
echo "Hub, dashboard, Pi scripts and both sketches updated on the Mac."
for sk in haven_gas_node haven_aqi_unit; do
  # the Wi-Fi password is kept out of git: each sketch folder needs its own wifi_secrets.h (kept by rsync)
  [ -f "$ARD/$sk/wifi_secrets.h" ] || echo "NOTE: $ARD/$sk has no wifi_secrets.h yet: copy wifi_secrets.example.h there to wifi_secrets.h and set the HavenHub password before flashing."
done

# ---------------------------------------------------------------- 3
step "3/5 Building the dashboard"
if command -v pnpm >/dev/null; then
  (cd "$HUB" && pnpm install --config.confirmModulesPurge=false && pnpm build) || fail "the dashboard build failed: paste this window to Claude"
else
  (cd "$HUB" && npm install && npm run build) || fail "the dashboard build failed: paste this window to Claude"
fi
echo "Built: $HUB/dist"

# ---------------------------------------------------------------- 4
step "4/5 Mac -> repo (build files only the Mac has)"
EXCL=(--exclude node_modules --exclude 'dist*' --exclude '.env*' --exclude '*.local' --exclude .DS_Store
      --exclude '*.log' --exclude backend --exclude pi --exclude .git --exclude .vite --exclude '*.zip'
      --exclude '*.pem' --exclude '*.key' --exclude .gitattributes)
# --ignore-existing: anything the repo already has stays the repo's (it is newer)
NEW="$(rsync -a --ignore-existing --dry-run --out-format='%n' "${EXCL[@]}" "$HUB/" "$REPO/code/hub/" | grep -v '/$' || true)"
if [ -z "$NEW" ]; then
  echo "Nothing new: the repo already has all the build files."
  trap - ERR; done_wait 0
fi
echo "$NEW" | sed 's/^/  + /'
# safety: no secrets in what goes to GitHub
if (cd "$HUB" && echo "$NEW" | tr '\n' '\0' | xargs -0 grep -lIE 'service_role|sb_secret_|SUPABASE_SERVICE|PRIVATE KEY|VAPID_PRIVATE' 2>/dev/null); then
  fail "the files listed just above look like they contain a secret key; remove it from them first"
fi
rsync -a --ignore-existing "${EXCL[@]}" "$HUB/" "$REPO/code/hub/"

# ---------------------------------------------------------------- 5
step "5/5 Pushing to GitHub (branch $BRANCH)"
if ! git -C "$REPO" config user.email >/dev/null; then
  read -r -p "Your name for the commit: " GN
  read -r -p "Your GitHub email for the commit: " GE
  git -C "$REPO" config user.name "$GN"
  git -C "$REPO" config user.email "$GE"
fi
git -C "$REPO" checkout -q -B "$BRANCH"
git -C "$REPO" add code/hub
git -C "$REPO" commit -q -m "Dashboard build files from the Mac (index.html, main.tsx, Vite config, lockfile, assets)"
git -C "$REPO" push -q -u origin "$BRANCH" --force-with-lease || fail "the push failed (GitHub sign-in?)"
git -C "$REPO" checkout -q main
echo "Pushed. Opening the pull request page: merge it there."
command -v open >/dev/null && open "$GH/compare/main...$BRANCH?expand=1" || echo "$GH/compare/main...$BRANCH?expand=1"
trap - ERR
done_wait 0
