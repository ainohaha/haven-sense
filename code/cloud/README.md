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
| Phone alerts | `functions/notify/index.ts` (Supabase Edge Function) |

## 1. Create the project

1. Make a free project at supabase.com. Note the **Project URL**, the **anon key** and the **service_role key**, all under Project Settings > API.
2. Open the **SQL editor**, paste in `schema.sql` and run it.
3. Go to **Authentication > Providers** and make sure Email is on. Magic links work well for a phone.
4. Create your user. Either sign in once from the phone app, or use **Authentication > Users > Add user**.
5. Create your home and add yourself as a member, in the SQL editor:

   ```sql
   insert into homes (name) values ('Haven home') returning id;   -- copy this id
   insert into home_members (home_id, user_id)
     select '<home id>', id from auth.users where email = '<your email>';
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

3. Store the secrets and deploy the function from the `code/cloud` folder:

   ```bash
   supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:<your email> WEBHOOK_SECRET=<long random string>
   ```

   ```bash
   supabase functions deploy notify --no-verify-jwt
   ```

4. Go to **Database > Webhooks** and create a webhook. Set table `events`, event `INSERT`, type HTTP request and method POST. The URL is `https://<project>.supabase.co/functions/v1/notify`. Add the header `x-webhook-secret: <the same random string>`.

The phone app needs the **public** VAPID key when it is built (see the dashboard README). On iPhone, alerts work only after you add the app to the Home Screen and allow notifications. That needs iOS 16.4 or later.

What sends an alert:

| Event | Alert |
|---|---|
| A room reaches GET OUT | "GET OUT: Kitchen", urgent |
| A room reaches Attention | "Attention: Kitchen", with what is rising or "possible gas seen" |
| A room goes back to clear after an alert | "All clear: Kitchen" |
| A room goes offline while alerting | "Haven lost contact with Kitchen", urgent |
| Someone hushes an alarm | "Kitchen: alarm hushed", with who and for how long |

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
