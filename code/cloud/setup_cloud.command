#!/bin/bash
# Haven cloud setup: creates and wires up everything on Supabase, on YOUR account.
# Double-click on the Mac (or run: bash code/cloud/setup_cloud.command). Needs Node (npx).
#
# What it does, in order:
#   1. Signs you in to Supabase (a browser window opens; create a free account there if needed)
#   2. Creates the project "haven" in the region you pick (or reuses it on a second run)
#   3. Loads the database (schema.sql: tables, access rules, live updates, invites)
#   4. Creates your home and invites your email (you become a member when you first sign in)
#   5. Makes the phone-alert keys and deploys the "notify" function, and the trigger that calls it
#   6. Writes the Pi's cloud.env and, if the Mac is on HavenHub, copies it to the Pi
#   7. Builds the phone app (needs the dashboard build files in code/hub)
# Everything secret is kept in ~/.haven-cloud on this Mac (and ~/.haven on the Pi), never in git.
# Running it again is safe: it reuses the project, home and keys it saved there.
set -euo pipefail
umask 077            # every file this writes (state, keys, cloud.env) is readable by you only

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
CLOUD="$REPO/code/cloud"
HUB="$REPO/code/hub"
STATE_DIR="$HOME/.haven-cloud"
STATE="$STATE_DIR/state.env"
PI=haventeam@10.42.0.1
REGIONS="us-east-1 us-east-2 us-west-1 us-west-2 ca-central-1 sa-east-1 eu-west-1 eu-west-2 eu-west-3 eu-central-1 eu-central-2 eu-north-1 ap-south-1 ap-southeast-1 ap-southeast-2 ap-northeast-1 ap-northeast-2 ap-east-1"

done_wait() { echo; read -r -p "Press Enter to close this window" _ || true; exit "${1:-0}"; }
fail() { echo; echo "STOPPED: $*"; echo "Nothing is lost: fix the problem and run this again; it picks up where it stopped."; done_wait 1; }
step() { echo; echo "== $*"; }
sb() { npx -y supabase@2 "$@"; }
json() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);$1})"; }
save() { # save KEY VALUE into the state file
  touch "$STATE"; chmod 600 "$STATE"
  grep -v "^$1=" "$STATE" > "$STATE.tmp" || true
  printf '%s=%q\n' "$1" "$2" >> "$STATE.tmp"
  mv "$STATE.tmp" "$STATE"
}

trap 'fail "a command failed (see the lines above)"' ERR
mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"
# shellcheck disable=SC1090
[ -f "$STATE" ] && . "$STATE"

command -v node >/dev/null || fail "Node.js is not installed. Get it from nodejs.org (LTS), then run this again."
command -v openssl >/dev/null || fail "openssl is missing"

echo "Haven cloud setup"
echo "Secrets go to $STATE_DIR (on this Mac only)."

# ---------------------------------------------------------------- 1. sign in
step "1/7 Supabase sign-in"
if ! sb projects list >/dev/null 2>&1; then
  echo "A browser window opens. Sign in (or create a free account), then come back here."
  sb login || fail "Supabase sign-in did not finish"
fi
echo "Signed in."

# ---------------------------------------------------------------- 2. project
step "2/7 Project"
if [ -n "${REF:-}" ] && sb projects api-keys --project-ref "$REF" >/dev/null 2>&1; then
  echo "Using the project from last time: $REF ($REGION)"
else
  NAME="${NAME:-haven}"
  echo "Regions: $REGIONS"
  read -r -p "Region close to you (can't be changed later) [us-east-1]: " REGION
  REGION="${REGION:-us-east-1}"
  case " $REGIONS " in *" $REGION "*) ;; *) fail "unknown region $REGION";; esac

  ORGS="$(sb orgs list --output json)"
  NORG="$(echo "$ORGS" | json 'console.log(j.length)')"
  if [ "$NORG" = "0" ]; then fail "Your Supabase account has no organisation yet: create one at supabase.com/dashboard, then run this again."; fi
  if [ "$NORG" = "1" ]; then
    ORG="$(echo "$ORGS" | json 'console.log(j[0].id)')"
  else
    echo "$ORGS" | json 'j.forEach((o,i)=>console.log(`  ${i+1}. ${o.name} (${o.id})`))'
    read -r -p "Which organisation (number): " N
    ORG="$(echo "$ORGS" | json "console.log(j[$((N-1))].id)")"
  fi

  if [ ! -f "$STATE_DIR/db-password.txt" ]; then
    openssl rand -base64 30 | tr -d '/+=\n' > "$STATE_DIR/db-password.txt"
    chmod 600 "$STATE_DIR/db-password.txt"
  fi
  echo "Creating project \"$NAME\" in $REGION (free tier)..."
  OUT="$(sb projects create "$NAME" --org-id "$ORG" --db-password "$(cat "$STATE_DIR/db-password.txt")" --region "$REGION" --output json 2>&1)" || {
    echo "$OUT"; fail "could not create the project (the free tier allows 2 active projects)"; }
  REF="$(echo "$OUT" | json 'console.log(j.ref||j.id||"")' 2>/dev/null || true)"
  if [ -z "$REF" ]; then
    REF="$(sb projects list --output json | json "const p=j.find(p=>p.name==='$NAME');console.log(p?(p.ref||p.id):'')")"
  fi
  [ -n "$REF" ] || fail "the project was created but its id could not be read; run this again"
  save REF "$REF"; save REGION "$REGION"; save NAME "$NAME"
  echo "Project $REF created."
fi
URL="https://$REF.supabase.co"

echo "Waiting for the project to start (can take a few minutes)..."
KEYS=""
for _ in $(seq 60); do
  KEYS="$(sb projects api-keys --project-ref "$REF" --reveal --output json 2>/dev/null || true)"
  [ -n "$KEYS" ] && echo "$KEYS" | json 'process.exit(j.length?0:1)' 2>/dev/null && break
  sleep 10
done
pick='const k=o=>o.api_key||o.key||o.value||"";'
ANON="$(echo "$KEYS" | json "$pick const a=j.find(o=>o.name==='anon')||j.find(o=>/publishable/.test(o.type||o.name||'')||k(o).startsWith('sb_publishable_'));console.log(a?k(a):'')")"
SERVICE="$(echo "$KEYS" | json "$pick const a=j.find(o=>o.name==='service_role')||j.find(o=>/secret/.test(o.type||o.name||'')||k(o).startsWith('sb_secret_'));console.log(a?k(a):'')")"
[ -n "$ANON" ] && [ -n "$SERVICE" ] || fail "could not read the project's API keys yet; wait a minute and run this again"
for _ in $(seq 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL/rest/v1/" -H "apikey: $ANON" || true)"
  case "$code" in 2*|4*) break;; esac
  sleep 10
done
echo "Project is up: $URL"

run_sql() { # run a SQL file on the project (Management API; falls back to a linked connection)
  if ! sb db query --project-ref "$REF" -f "$1" >/dev/null 2>"$STATE_DIR/sql.err"; then
    sb link --project-ref "$REF" -p "$(cat "$STATE_DIR/db-password.txt")" --workdir "$CLOUD" >/dev/null 2>&1 || true
    sb db query --linked --workdir "$CLOUD" -f "$1" >/dev/null 2>"$STATE_DIR/sql.err" || { cat "$STATE_DIR/sql.err"; return 1; }
  fi
}

# ---------------------------------------------------------------- 3. database
step "3/7 Database (tables, access rules, live updates)"
run_sql "$CLOUD/schema.sql" || fail "loading schema.sql failed"
echo "Done."

# ---------------------------------------------------------------- 4. home + invite
step "4/7 Your home"
if [ -z "${EMAIL:-}" ]; then
  read -r -p "Your email (you'll sign in to the phone app with it): " EMAIL
  save EMAIL "$EMAIL"
fi
read -r -p "Other people to invite (emails separated by spaces, or Enter for none): " MORE || MORE=""
HOME_ID="${HOME_ID:-$(node -e 'console.log(require("crypto").randomUUID())')}"
SQL="$STATE_DIR/home.sql"
{
  echo "insert into public.homes (id, name) values ('$HOME_ID', 'Haven home') on conflict (id) do nothing;"
  for e in $EMAIL $MORE; do
    e="${e//\'/}"
    echo "insert into public.home_invites (email, home_id) values (lower('$e'), '$HOME_ID') on conflict (email) do update set home_id = excluded.home_id;"
  done
} > "$SQL"
run_sql "$SQL" || fail "creating the home failed"
rm -f "$SQL"
save HOME_ID "$HOME_ID"
echo "Home $HOME_ID; invited: $EMAIL $MORE"

# ---------------------------------------------------------------- 5. alerts
step "5/7 Phone alerts"
if [ -z "${VAPID_PUBLIC:-}" ]; then
  V="$(npx -y web-push@3.6.7 generate-vapid-keys --json)"
  VAPID_PUBLIC="$(echo "$V" | json 'console.log(j.publicKey)')"
  VAPID_PRIVATE="$(echo "$V" | json 'console.log(j.privateKey)')"
  save VAPID_PUBLIC "$VAPID_PUBLIC"; save VAPID_PRIVATE "$VAPID_PRIVATE"
fi
if [ -z "${WEBHOOK_SECRET:-}" ]; then
  WEBHOOK_SECRET="$(openssl rand -hex 24)"
  save WEBHOOK_SECRET "$WEBHOOK_SECRET"
fi
sb secrets set --project-ref "$REF" VAPID_PUBLIC_KEY="$VAPID_PUBLIC" VAPID_PRIVATE_KEY="$VAPID_PRIVATE" \
  VAPID_SUBJECT="mailto:$EMAIL" WEBHOOK_SECRET="$WEBHOOK_SECRET" >/dev/null
sb functions deploy notify --project-ref "$REF" --use-api --no-verify-jwt --workdir "$CLOUD"
SQL="$STATE_DIR/webhook.sql"
sed -e "s|__FUNCTION_URL__|$URL/functions/v1/notify|" -e "s|__WEBHOOK_SECRET__|$WEBHOOK_SECRET|" \
  "$CLOUD/webhook.sql.template" > "$SQL"
run_sql "$SQL" || fail "creating the alert trigger failed"
rm -f "$SQL"
echo "Alert function deployed; every new event now calls it."

# ---------------------------------------------------------------- 6. the Pi
step "6/7 The Pi"
cat > "$STATE_DIR/cloud.env" <<EOF
SUPABASE_URL=$URL
SUPABASE_SERVICE_KEY=$SERVICE
HAVEN_HOME_ID=$HOME_ID
READINGS_EVERY_S=10
EOF
chmod 600 "$STATE_DIR/cloud.env"
if nc -z -w 3 10.42.0.1 22 2>/dev/null; then
  echo "The Pi is reachable: copying cloud.env (type the Pi password if asked)..."
  scp -q "$STATE_DIR/cloud.env" "$PI:/tmp/haven-cloud.env" && \
  ssh -t "$PI" 'mkdir -p ~/.haven && chmod 700 ~/.haven && mv /tmp/haven-cloud.env ~/.haven/cloud.env && chmod 600 ~/.haven/cloud.env && (test -f ~/haven_hub/backend/cloud.py || echo "NOTE: cloud.py is not on the Pi yet: run Update Haven Pi.command") && sudo systemctl restart haven-hub' \
    && PI_DONE=1 || echo "Copy to the Pi failed; see below for doing it by hand."
fi
if [ -z "${PI_DONE:-}" ]; then
  echo "Not copied to the Pi (the Mac is not on HavenHub). Later, on HavenHub, run:"
  echo "  scp ~/.haven-cloud/cloud.env $PI:~/.haven/cloud.env && ssh -t $PI sudo systemctl restart haven-hub"
fi
echo "The Pi also needs internet for this: USB Wi-Fi adapter on wlan1 (see code/cloud/README.md)."

# ---------------------------------------------------------------- 7. phone app
step "7/7 Phone app"
cat > "$HUB/.env.phone" <<EOF
VITE_SUPABASE_URL=$URL
VITE_SUPABASE_ANON_KEY=$ANON
VITE_VAPID_PUBLIC_KEY=$VAPID_PUBLIC
EOF
PHONE_BUILT=""
if [ -f "$HUB/index.html" ] && [ -f "$HUB/src/main.tsx" ]; then
  (cd "$HUB" && (command -v pnpm >/dev/null && pnpm install --silent || npm install --silent) && npx vite build --mode phone --outDir dist-phone) \
    && PHONE_BUILT=1 || echo "The phone build failed (see above)."
else
  echo "The dashboard build files (index.html, src/main.tsx, ...) are not in code/hub yet:"
  echo "run code/mac/sync_dashboard.command first, then run this again to build the phone app."
fi

# ---------------------------------------------------------------- summary
echo
echo "================================================================"
echo "Cloud is set up."
echo "  Project:   $URL  (dashboard: https://supabase.com/dashboard/project/$REF)"
echo "  Home id:   $HOME_ID"
echo "  Secrets:   $STATE_DIR  (keep this folder private; back it up)"
echo
echo "Left for you (these need your hands):"
n=1
if [ -n "$PHONE_BUILT" ]; then
  echo " $n. Put the phone app online: drag the folder code/hub/dist-phone onto https://app.netlify.com/drop"
  echo "    (free; sign in to keep the site). Note the address it gives you."; n=$((n+1))
  echo " $n. In the Supabase dashboard: Authentication > URL Configuration > Site URL = that address."; n=$((n+1))
  echo " $n. On your phone open the address, sign in with $EMAIL, then (iPhone) Share > Add to Home Screen,"
  echo "    open Haven from the Home Screen and tap Devices > Turn on alerts."; n=$((n+1))
fi
[ -z "${PI_DONE:-}" ] && { echo " $n. Copy cloud.env to the Pi (command above)."; n=$((n+1)); }
echo " $n. Plug the USB Wi-Fi adapter into the Pi and join your Wi-Fi (code/cloud/README.md, step 2)."
echo "================================================================"
trap - ERR
done_wait 0
