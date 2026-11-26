// Supabase Edge Function "notify": sends a phone alert (Web Push) for Haven events.
//
// Called on every INSERT into public.events by the trigger in webhook.sql.template
// (or a Database Webhook); see code/cloud/README.md.
// Secrets (supabase secrets set ...):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   from: npx web-push generate-vapid-keys
//   VAPID_SUBJECT                         e.g. mailto:you@example.com (who to contact about the pushes)
//   WEBHOOK_SECRET                        any long random string; the webhook sends it as x-webhook-secret
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
//
// Deploy: supabase functions deploy notify --no-verify-jwt

import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const env = (k: string) => Deno.env.get(k) ?? "";
webpush.setVapidDetails(env("VAPID_SUBJECT") || "mailto:haven@example.invalid", env("VAPID_PUBLIC_KEY"),
  env("VAPID_PRIVATE_KEY"));
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

type HavenEvent = {
  id: number; home_id: string; ts: string; kind: string; room_id: string | null;
  data: Record<string, unknown>;
};
type Alert = { title: string; body: string; tag: string; urgent: boolean };

const NAME: Record<string, string> = {
  co: "Carbon monoxide", ch4_lel: "Methane", co2: "Stuffiness", voc: "Chemical fumes",
  nox: "Combustion fumes", pm25: "Fine particles", pm10: "Coarse particles", rh: "Humidity",
  co_exposure: "Carbon monoxide",
};

// "24% LEL" / "120 ppm" from the level event's reading (metric, value)
function reading(metric: unknown, value: unknown): string | null {
  if (typeof value !== "number") return null;
  if (metric === "ch4_lel") return `${Math.round(value)}% LEL`;
  if (metric === "co" || metric === "co2") return `${Math.round(value)} ppm`;
  if (metric === "pm25") return `${value.toFixed(0)} µg/m³`;
  return null;
}

const WHAT: Record<string, string> = {
  co: "carbon monoxide", ch4_lel: "natural gas", co2: "CO2", voc: "chemical fumes",
  nox: "combustion fumes", pm25: "fine particles", pm10: "dust", rh: "humidity",
  plume: "gas seen on the camera",
};

// What a phone should say about an event, or null for no alert
export function alertFor(ev: HavenEvent): Alert | null {
  const room = String(ev.data.room_name ?? ev.room_id ?? "a room");
  const tag = `haven-${ev.room_id ?? "home"}`;
  if (ev.kind === "level") {
    const level = String(ev.data.level), prev = String(ev.data.previous);
    if (level === "danger") {
      // Lock screen design: "Methane: Danger in Kid's bedroom" / "24% LEL and rising. Leave the house now. ..."
      const metric = ev.data.metric ?? (ev.data.confirmed_by === "co_exposure" ? "co" : ev.data.confirmed_by);
      const name = NAME[String(metric)] ?? "Gas";
      const r = reading(metric, ev.data.value);
      const co = metric === "co" || metric === "co_exposure";
      const lead = ev.data.confirmed_by === "co_exposure" ? `Carbon monoxide has stayed high${r ? ` (${r})` : ""}. `
        : r ? `${r} and rising. ` : co ? "Carbon monoxide is high. " : "Gas seen on the camera and confirmed by the sensors. ";
      const act = co ? "Get everyone outside to fresh air now." : "Leave the house now.";
      return { title: `${name}: Danger in ${room}`, body: `${lead}${act} Tap to find the leak or get help.`, tag, urgent: true };
    }
    if (level === "attention") {
      const what = WHAT[String(ev.data.worst)] ?? "air quality";
      const body = ev.data.worst === "plume" ? `Possible gas seen in ${room}. Sensors are normal so far.`
        : `Rising ${what} in ${room}.`;
      return { title: `Attention: ${room}`, body, tag, urgent: false };
    }
    if (level === "clear" && (prev === "danger" || prev === "attention")) {
      return { title: `All clear: ${room}`, body: `${room} is back to normal.`, tag, urgent: false };
    }
    if (level === "offline" && (prev === "danger" || prev === "attention")) {
      return { title: `Haven lost contact with ${room}`, body: `It was alerting before it went offline. Check the room.`,
        tag, urgent: true };
    }
    return null;
  }
  if (ev.kind === "hush") {
    const mins = Math.round(Number(ev.data.seconds ?? 300) / 60);
    return { title: `${room}: alarm hushed`, body: `Quiet for ${mins} min (by ${ev.data.by ?? "someone"}). It sounds again if it gets worse.`,
      tag: `${tag}-hush`, urgent: false };
  }
  if (ev.kind === "emergency") {
    return { title: `Emergency: help asked for at home`, body: `Someone asked for emergency help ${ev.data.by === "phone" ? "in the Haven app" : "on the hub"}${ev.room_id ? ` (${room})` : ""}. Call 911 if no one has yet.`,
      tag: `${tag}-emergency`, urgent: true };
  }
  return null;
}

Deno.serve(async (req) => {
  if (env("WEBHOOK_SECRET") && req.headers.get("x-webhook-secret") !== env("WEBHOOK_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const payload = await req.json();
  if (payload?.table !== "events" || payload?.type !== "INSERT") return new Response("ignored", { status: 200 });
  const ev = payload.record as HavenEvent;
  const alert = alertFor(ev);
  if (!alert) return new Response("no alert", { status: 200 });

  const { data: subs, error } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth")
    .eq("home_id", ev.home_id);
  if (error) return new Response(`subscriptions: ${error.message}`, { status: 500 });

  const message = JSON.stringify({ ...alert, room: ev.room_id, url: ev.room_id ? `/?room=${ev.room_id}` : "/" });
  let sent = 0, dropped = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, message,
        { TTL: alert.urgent ? 600 : 3600, urgency: alert.urgent ? "high" : "normal" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {     // the phone unsubscribed or reinstalled: forget it
        await db.from("push_subscriptions").delete().eq("id", s.id);
        dropped++;
      } else {
        console.error("push failed", code, String(e));
      }
    }
  }));
  return new Response(JSON.stringify({ sent, dropped }), { headers: { "Content-Type": "application/json" } });
});
