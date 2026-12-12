# Haven cloud (Supabase)

The Pi keeps working on its own. The cloud adds four things:

- a stored history of readings and events
- the phone app, with the same screens as the hub
- phone alerts
- hush and privacy controls from the phone

The camera picture never leaves the house.

```
gas node / bird ──► Pi hub ──(outgoing HTTPS only)──► Supabase ──► phone app
                      ▲                                   │  (live state, push alerts)
                      └──────── commands (hush, privacy) ◄┘
```

| Piece | Where |
|---|---|
| Database tables and access rules | `schema.sql` |
| Pi side: uploads data, runs phone commands | `../hub/backend/cloud.py` (started by `haven_hub.py`) |
| Phone alerts | `supabase/functions/notify/index.ts` (Supabase Edge Function) and `webhook.sql.template` (the trigger that calls it) |
| One-step setup from the Mac | `setup_cloud.command` |

## Fastest way: one script on the Mac

Double-click `code/cloud/setup_cloud.command` in your clone of the repo, or run it in Terminal. It needs Node.js.

It asks three things: a region, your email, and anyone else to invite. It does the rest itself:

- signs you in to Supabase in the browser
- creates the project
- loads `schema.sql`
- creates your home and invites your email
- makes the alert keys, deploys `notify` and adds the trigger that calls it
- writes the Pi's `cloud.env` and copies it over if the Mac is on HavenHub
- builds the phone app, if the dashboard build files are in `code/hub`

All secrets stay in `~/.haven-cloud` on the Mac. Running it again is safe: it reuses the same project, home and keys.

Three things still need your hands afterwards, and the script lists them at the end:

1. Put `code/hub/dist-phone` online, for example by dragging it onto Netlify Drop.
2. Set that address as the **Site URL** under Authentication > URL Configuration.
3. Plug the USB Wi-Fi adapter into the Pi.

The steps below are the same setup by hand, for reference.

## 1. Create the project

1. Make a free project at supabase.com. Note the **Project URL**, the **anon key** and the **service_role key**, all under Project Settings > API.
2. Open the **SQL editor**, paste in `schema.sql` and run it.
3. Go to **Authentication > Providers** and make sure Email is on. Magic links work well for a phone.
4. Create your user. Either sign in once from the phone app, or use **Authentication > Users > Add user**.
5. Create your home and invite yourself, in the SQL editor. Whoever signs in with an invited email becomes a member automatically:

   ```sql
   insert into homes (name) values ('Haven home') returning id;   -- copy this id
   insert into home_invites (email, home_id) values ('<your email>', '<home id>');
   ```

   Repeat the second line for each person who should see the home and get alerts.

## 2. Connect the Pi

The Pi needs internet. HavenHub keeps using the built-in Wi-Fi, and a **USB Wi-Fi adapter** (wlan1) joins your home or campus Wi-Fi. A network that makes you log in through a web page won't work for the Pi.

```bash
sudo nmcli connection add type wifi ifname wlan1 con-name haven-uplink ssid "<your wifi>" wifi-sec.key-mgmt wpa-psk wifi-sec.psk "<password>" connection.autoconnect yes
```

`pi/setup.sh` does this for you if you run it with `HAVEN_UPLINK_SSID=... HAVEN_UPLINK_PASS=...`.

Then put the keys **on the Pi only**. They must never go into the repo or the phone app.

```bash
mkdir -p ~/.haven && nano ~/.haven/cloud.env
```

```
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_KEY=<service_role key>
HAVEN_HOME_ID=<home id from step 1.5>
READINGS_EVERY_S=10
```

```bash
chmod 600 ~/.haven/cloud.env
```

```bash
sudo systemctl restart haven-hub
```

```bash
journalctl -u haven-hub -f
```

The log should say `cloud: on` and then `cloud: connected to Supabase`. Rows then appear in the Table editor.

If the internet drops, readings and events wait in `~/.haven/outbox.sqlite` and are sent once it's back. A phone command older than 2 minutes is refused, so a hush queued while the Pi was offline can't silence a later alarm.

## 3. Phone alerts (Web Push)

1. Make a key pair once, on any computer with Node:

   ```bash
   npx web-push generate-vapid-keys
   ```

2. Install the Supabase CLI and link the project:

   ```bash
   supabase login
   ```

   ```bash
   supabase link --project-ref <project ref>
   ```

3. Store the secrets and deploy the function. Run these from the `code/cloud` folder, which holds `supabase/functions/notify`:

   ```bash
   supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:<your email> WEBHOOK_SECRET=<long random string>
   ```

   ```bash
   supabase functions deploy notify --no-verify-jwt --use-api
   ```

4. Connect events to the function. Either run `webhook.sql.template` in the SQL editor with its two placeholders filled in, or go to **Database > Webhooks** and create one there. For a Webhooks entry, set table `events`, event `INSERT`, type HTTP request and method POST. The URL is `https://<project>.supabase.co/functions/v1/notify`, with the header `x-webhook-secret: <the same random string>`.

The phone app needs the **public** VAPID key when it is built (see the dashboard README). On iPhone, alerts work only after you add the app to the Home Screen and allow notifications. That needs iOS 16.4 or later.

What sends an alert:

| Event | Alert |
|---|---|
| A room reaches GET OUT | "Methane: Danger in Kitchen" (the sensor and its reading), urgent |
| A room reaches Attention | "Attention: Kitchen", with what is rising or "possible gas seen" |
| A room goes back to clear after an alert | "All clear: Kitchen" |
| A room goes offline while alerting | "Haven lost contact with Kitchen", urgent |
| Someone hushes an alarm | "Kitchen: alarm hushed", with who and for how long |

## 3b. Phones without an account (pair by QR, added 2026-11-30)

A phone can join the home with no email or password. The hub's screen shows a one-time code and a QR code (**Settings > Household > Add a phone**). The phone scans the QR code, or types the code in the app. It then signs in anonymously (a hidden identity kept on that phone) and the database adds it to the home. Each code works once, for 10 minutes. Only a SHA-256 of each code is stored, and only the hub's own screen can make codes (`POST /api/pair` answers localhost only).

To switch it on:

1. Run `schema.sql` again in the SQL editor (safe to repeat). It adds `home_pair_codes`, the `haven_pair()` function and the policy that lets a phone remove itself.
2. In the Supabase dashboard, allow anonymous sign-ins (Authentication, Sign In / Providers). Without it the phone says "Pairing is not switched on yet". Supabase's documentation recommends CAPTCHA or rate limits for anonymous sign-ins against abuse; check their current guidance.
3. On the Pi, add the phone app's address to `~/.haven/cloud.env`, so the QR code opens it:

   ```
   HAVEN_PHONE_URL=https://<your phone app address>
   ```

   Then `sudo systemctl restart haven-hub`. Without it the hub shows the code only, to type in.

Who can join: anyone who sees the hub's screen while a code is shown. A phone leaves with **Settings > Remove this phone** in the app. To remove one from here, delete its row in `home_members` (role `phone`). Email sign-in still works for existing accounts ("Sign in with email instead").

On iPhone, a Home Screen app may keep its own storage apart from Safari (not verified on a device). If the QR code opens Safari but Haven is already on the Home Screen, open Haven from the Home Screen and type the code there.

## 4. Using the data

Readings arrive about every 10 s per device, as JSON in `readings.metrics`. Two examples:

```sql
-- CO in the kids' room over the last day, 5-minute averages
select date_trunc('minute', ts) - (extract(minute from ts)::int % 5) * interval '1 minute' as t,
       avg((metrics->>'co')::float) as co_ppm
from readings where device_id = 'node-kids' and ts > now() - interval '1 day' and metrics ? 'co'
group by 1 order by 1;

-- every alert this week
select ts, room_id, data->>'level' as level, data->>'worst' as why
from events where kind = 'level' and ts > now() - interval '7 days' order by ts;
```

**Size.** Two devices at 10 s make about 17,000 rows a day. That is roughly 5 MB, so the free tier's 500 MB lasts a few months. The end of `schema.sql` has an optional daily clean-up that keeps 90 days. You can also raise `READINGS_EVERY_S`.

**Status.** The hub side (`cloud.py`) and the schema are tested against a mock of Supabase's REST API and a local Postgres. The push function and the webhook have not been run against a live project yet.
