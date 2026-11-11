import { useEffect, useState } from "react";
import {
  CARDS,
  ago,
  clock,
  dayLabel,
  duration,
  useHubConnection,
  type HubDevice,
  type HubEvent,
  type HubRoom,
  type Level,
  type Metric,
  type Safety,
} from "./hub";

// Screens from the "Home Air Quality Monitor" Figma Make design, driven by the Haven hub.
// Live data comes from backend/haven_hub.py (polled by hub.ts). Open with ?demo to show
// the design's static example data instead (tap the dial to cycle the scenarios).

const A = "/assets";
const DEMO = new URLSearchParams(window.location.search).has("demo");

type Page = { name: "home" } | { name: "room"; room: string } | { name: "history" } | { name: "devices" };

const DIAL: Record<Safety, { text: string; color: string; outer: string }> = {
  clear: { text: "All clear", color: "#2c352e", outer: `${A}/9cda4.svg` },
  attention: { text: "Attention", color: "#2c352e", outer: `${A}/2039b.svg` },
  danger: { text: "GET OUT", color: "#c42621", outer: `${A}/a03a7.svg` },
};

// Colour per level, and the design's bar fill as a minimum
const ROOM_UI: Record<Level, { color: string; fill: number }> = {
  clear: { color: "#52b67a", fill: 7.83 },
  fair: { color: "#52b67a", fill: 24 },
  attention: { color: "#d47d39", fill: 56.6 },
  danger: { color: "#9a2723", fill: 100 },
  unknown: { color: "#9aa19a", fill: 0 },
  none: { color: "#9aa19a", fill: 0 },
};

const ROOM_ICONS: Record<string, string> = {
  main_bedroom: `${A}/47414.svg`,
  kids_bedroom: `${A}/0f6e7.svg`,
  kitchen: `${A}/ccf69.svg`,
  utility_room: `${A}/449ef.svg`,
};

const KIND_NAMES: Record<string, string> = { gas: "Gas node", aqi: "Air quality unit" };

function statusColor(level: Level, color: string) {
  if (level === "danger") return "#c42621";
  if (level === "attention") return "#d47d39";
  if (level === "unknown") return "#9aa19a";
  return color;
}

function useNow(stepMs = 10000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}

// ---------------------------------------------------------------- shared pieces

function Sidebar({ page, go }: { page: Page; go: (p: Page) => void }) {
  const now = useNow();
  const nav = [
    { label: "Home", icon: `${A}/6edd8.svg`, to: { name: "home" } as Page, active: page.name === "home" || page.name === "room" },
    { label: "History", icon: `${A}/07f21.svg`, to: { name: "history" } as Page, active: page.name === "history" },
    { label: "Devices", icon: `${A}/79e8e.svg`, to: { name: "devices" } as Page, active: page.name === "devices" },
  ];
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <img className="brand-mark" src={`${A}/b3e5b.png`} alt="Home" />
      <nav>
        {nav.map((item) => (
          <button
            type="button"
            key={item.label}
            className={`nav-item ${item.active ? "active" : ""}`}
            onClick={() => go(item.to)}
            aria-current={item.active ? "page" : undefined}
          >
            <img src={item.icon} alt="" />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
      <div className="clock">
        <strong>{now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}</strong>
        <span>{now.toLocaleDateString([], { weekday: "long" })}</span>
      </div>
    </aside>
  );
}

function Meter({ color, fill, className = "" }: { color: string; fill: number; className?: string }) {
  return (
    <div className={`meter ${className}`}>
      {fill > 0 && <span style={{ width: `${fill}%`, background: `linear-gradient(90deg, ${color}, ${color}00)` }} />}
    </div>
  );
}

// ---------------------------------------------------------------- home

function RoomCard({ room, onClick }: { room: HubRoom; onClick?: () => void }) {
  const ui = ROOM_UI[room.level];
  return (
    <button
      type="button"
      className={`room-card ${onClick ? "" : "room-card--empty"}`}
      onClick={onClick}
      disabled={!onClick}
    >
      <span className="room-name">
        <img src={ROOM_ICONS[room.id] ?? `${A}/6edd8.svg`} alt="" />
        <strong>{room.name}</strong>
      </span>
      <Meter color={ui.color} fill={ui.fill ? Math.max(ui.fill, room.fill) : 0} />
      <span className="room-status" style={{ color: ui.color }}>
        {room.label}
      </span>
    </button>
  );
}

function Home({
  state,
  headline,
  rooms,
  connected,
  onDial,
  openRoom,
}: {
  state: Safety;
  headline: string;
  rooms: HubRoom[];
  connected: boolean;
  onDial: () => void;
  openRoom: (id: string) => void;
}) {
  const now = useNow(60000);
  const dial = DIAL[state];
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
  return (
    <main className="home-page">
      <header className="page-heading home-heading">
        <span>{date.toUpperCase()}</span>
        <h1>{headline}</h1>
      </header>

      <button
        type="button"
        className="dial"
        onClick={onDial}
        aria-label={DEMO ? `Home status: ${dial.text}. Activate to show the next scenario.` : `Home status: ${dial.text}.`}
      >
        <img className="dial-outer" src={dial.outer} alt="" />
        <img className="dial-inner" src={`${A}/1ae78.svg`} alt="" />
        <strong style={{ color: dial.color }}>{connected ? dial.text : "…"}</strong>
      </button>

      <section className="rooms" aria-label="Rooms">
        {rooms.slice(0, 4).map((room) => (
          <RoomCard key={room.id} room={room} onClick={room.level !== "none" ? () => openRoom(room.id) : undefined} />
        ))}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- room detail

function MetricCard({ metric }: { metric: Metric }) {
  return (
    <article className={`metric-card metric-card--${metric.level}`}>
      <h3>{metric.name}</h3>
      <span className="metric-detail">{metric.detail}</span>
      <div className="metric-value">
        <strong>{metric.display}</strong>
        {metric.unit && metric.value !== null && <span>{metric.unit}</span>}
      </div>
      <Meter color={metric.color} fill={metric.fill} />
      <span className="metric-status" style={{ color: statusColor(metric.level, metric.color) }}>
        {metric.status}
      </span>
    </article>
  );
}

// The hub's relay of the gas node's camera. Detection view = the hub's BOS overlay;
// plain = the camera as it is. Full screen covers the whole display until closed.
const VIEW_KEY = "haven-camera-view";
function loadPlain() {
  try {
    return localStorage.getItem(VIEW_KEY) === "plain";
  } catch {
    return false;
  }
}

function CameraFeed({ url, room, plume, confirmed }: { url: string | null; room: string; plume: boolean; confirmed: boolean }) {
  const [state, setState] = useState<"loading" | "live" | "error">("loading");
  const [plain, setPlain] = useState(loadPlain);
  const [full, setFull] = useState(false);
  const src = url && plain ? `${url}?raw=1` : url;
  useEffect(() => setState("loading"), [src]);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  const togglePlain = () => {
    const next = !plain;
    setPlain(next);
    try {
      localStorage.setItem(VIEW_KEY, next ? "plain" : "detection");
    } catch {
      /* storage blocked: the choice lasts until reload */
    }
  };

  if (DEMO)
    return (
      <div className="feed-image">
        <img src={`${A}/27bd4.png`} alt={`A view of the ${room}`} />
      </div>
    );
  return (
    <div className={`feed-image feed-image--live${full ? " feed-image--full" : ""}`}>
      {!src && <span className="feed-note">No camera in this room</span>}
      {src && state !== "error" && (
        <img key={src} src={src} alt={`${room} camera${plain ? "" : ", with gas detection overlay"}`} onLoad={() => setState("live")} onError={() => setState("error")} />
      )}
      {src && state === "live" && <span className="live-badge live-badge--on">LIVE</span>}
      {plume && <span className="plume-badge">{confirmed ? "Gas plume detected" : "Possible gas, sensors normal"}</span>}
      {src && state === "loading" && <span className="feed-note">Connecting to the camera…</span>}
      {src && state === "error" && (
        <button type="button" className="feed-note feed-note--retry" onClick={() => setState("loading")}>
          Camera not reachable · tap to retry
        </button>
      )}
      {src && (
        <div className="feed-controls">
          <button type="button" className="feed-control" onClick={togglePlain}>
            {plain ? "Show detection" : "Plain camera"}
          </button>
          <button type="button" className="feed-control" onClick={() => setFull(!full)}>
            {full ? "✕ Exit full screen" : "Full screen"}
          </button>
        </div>
      )}
    </div>
  );
}

function RoomDetail({ room, goBack }: { room: HubRoom | undefined; goBack: () => void }) {
  const facts = room
    ? [
        ...room.devices.map((d) => `${KIND_NAMES[d.kind] ?? d.id}${d.online ? "" : " offline"}`),
        room.camera && !room.camera.streaming ? "camera offline" : null,
        room.camera?.streaming && room.camera.phase !== "run" ? "learning the scene" : null,
        room.temp != null ? `${room.temp.toFixed(1)} °C` : null,
        room.humidity != null ? `${Math.round(room.humidity)}% humidity` : null,
      ].filter(Boolean)
    : [];
  return (
    <main className="detail-page">
      <button type="button" className="back-button" onClick={goBack}>
        <img src={`${A}/45296.svg`} alt="" />
        Back
      </button>

      <section className="feed-column">
        <header className="page-heading room-heading">
          <span>ROOM</span>
          <h1>{room?.name ?? "Unknown room"}</h1>
        </header>
        <p className="feed-label">Live feed{facts.length ? ` · ${facts.join(" · ")}` : ""}</p>
        {room ? (
          <CameraFeed key={room.id} url={room.streamUrl} room={room.name} plume={room.plume} confirmed={room.level === "danger"} />
        ) : (
          <div className={`feed-image ${DEMO ? "" : "feed-image--live"}`} />
        )}
      </section>

      <section className="metrics" aria-label="Air quality metrics">
        {room && room.metrics.length ? (
          room.metrics.map((metric) => <MetricCard key={metric.key} metric={metric} />)
        ) : (
          <p className="empty-note">No sensors are assigned to this room yet.</p>
        )}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- history and devices

function EventRow({ e }: { e: HubEvent }) {
  const when = `${dayLabel(e.start)} · ${clock(e.start)}`;
  const how = e.end
    ? `${e.endReason === "offline" ? "Sensor went offline" : "Cleared"} after ${duration(e.end - e.start)}`
    : "Active now";
  const card = CARDS.find((c) => c.key === e.key); // none for a camera plume: no peak shown
  const peak = e.peak != null && card ? ` · peak ${e.peak.toFixed(card.decimals)}${e.unit ? ` ${e.unit}` : ""}` : "";
  return (
    <article className="list-card">
      <div>
        <span className="list-meta">{when}</span>
        <strong>
          {e.name} in {e.room}
        </strong>
        <span className="list-detail">
          {how}
          {peak}
        </span>
      </div>
      <span className={`pill ${e.end ? "pill--past" : e.level === "danger" ? "pill--danger" : "pill--attention"}`}>
        {e.end ? "Resolved" : e.level === "danger" ? "Danger" : "Attention"}
      </span>
    </article>
  );
}

function History({ events, connected }: { events: HubEvent[]; connected: boolean }) {
  return (
    <main className="list-page">
      <header className="page-heading">
        <span>HISTORY</span>
        <h1>Alerts</h1>
      </header>
      <div className="list">
        {events.length === 0 && (
          <p className="empty-note">
            {connected
              ? "No alerts yet. Any room reaching “Needs attention” or “Danger” is recorded here."
              : "Not connected to the hub."}
          </p>
        )}
        {events.map((e) => (
          <EventRow key={e.id} e={e} />
        ))}
      </div>
    </main>
  );
}

function deviceChips(d: HubDevice): [string, boolean][] {
  if (d.kind === "gas")
    return [
      ["CO sensor", d.metrics.co != null],
      ["Methane", d.metrics.ch4_mv != null],
      ["Camera", d.camera?.streaming === true],
    ];
  return [["SEN6x", d.sensorOk === true]];
}

const LOCAL = ["clear", "attention", "danger"];

function Devices({
  devices,
  rooms,
  connected,
  testAlarm,
  reref,
}: {
  devices: HubDevice[];
  rooms: HubRoom[];
  connected: boolean;
  testAlarm: (d: HubDevice, level: 0 | 1 | 2) => void;
  reref: (id: string) => void;
}) {
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? `${id} (unknown room id)`;
  return (
    <main className="list-page">
      <header className="page-heading">
        <span>DEVICES</span>
        <h1>Sensors</h1>
      </header>
      <div className="list">
        {devices.length === 0 && (
          <p className="empty-note">
            {connected
              ? "No devices yet. Power a board and it appears here within a few seconds."
              : "Not connected to the hub."}
          </p>
        )}
        {devices.map((d) => (
          <article className="list-card device-card" key={d.id}>
            <div>
              <span className="list-meta">
                {roomName(d.room)} · {d.id} · {d.ip ?? "no address"}
              </span>
              <strong>{KIND_NAMES[d.kind] ?? d.kind}</strong>
              <span className="list-detail">
                {d.online ? "Online" : `Offline · last seen ${ago(d.age)}`}
                {d.online && d.localLevel != null && ` · own reading: ${LOCAL[d.localLevel] ?? d.localLevel}`}
                {d.online && d.camera && (d.camera.streaming ? ` · camera ${d.camera.fps} fps` : " · camera not streaming")}
                {d.online && d.camera?.streaming && (d.camera.phase === "run" ? ` · watching the whole view for plumes (${d.camera.textured ?? 0} of ${d.camera.usable} areas detailed)` : " · learning the scene")}
                {d.online && d.camera?.moving && " · movement in view (ignored, not gas)"}
                {d.mode === "fallback" && " · detecting plumes on its own"}
              </span>
              <span className="chips">
                {deviceChips(d).map(([name, ok]) => (
                  <span key={name} className={`chip ${ok ? "chip--on" : ""}`}>
                    {ok ? "✓" : "✕"} {name}
                  </span>
                ))}
              </span>
            </div>
            {d.kind === "gas" && (
              <span className="button-row">
                <button type="button" className="text-button" onClick={() => testAlarm(d, 2)} disabled={!d.online}>
                  Test alarm
                </button>
                <button type="button" className="text-button" onClick={() => testAlarm(d, 0)} disabled={!d.online}>
                  Stop test
                </button>
                <button type="button" className="text-button" onClick={() => reref(d.id)} disabled={!d.camera?.streaming}>
                  Re-learn scene
                </button>
              </span>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------- demo data (?demo)

const DEMO_VALUES: Record<string, [string, Level, string, number]> = {
  ch4_ratio: ["1.00", "clear", "Clear", 8],
  co: ["0", "clear", "Clear", 8],
  co2: ["618", "fair", "Fair", 42],
  voc: ["20", "clear", "Clear", 8],
  nox: ["2", "clear", "Clear", 8],
  pm25: ["6", "clear", "Clear", 8],
};

function demoRooms(s: Safety): HubRoom[] {
  const level: Level = s;
  const co = s === "danger" ? 120 : s === "attention" ? 40 : 0;
  const metrics: Metric[] = CARDS.map((c) => {
    const [display, lvl, status, fill] = DEMO_VALUES[c.key];
    if (c.key === "co")
      return { ...c, value: co, display: String(co), level, status: { clear: "Clear", attention: "Needs attention", danger: "Danger" }[s], fill: Math.max(8, co * 0.66) };
    return { ...c, value: Number(display), display, level: lvl, status, fill };
  });
  return [
    ["main_bedroom", "Main bedroom"],
    ["kids_bedroom", "Kid’s bedroom"],
    ["kitchen", "Kitchen"],
    ["utility_room", "Utility room"],
  ].map(([id, name]) => {
    const here = id === "kids_bedroom";
    return {
      id, name, level: here ? level : "clear", label: { clear: "Clear", attention: "Needs attention", danger: "Danger" }[here ? s : "clear"],
      fill: 0, worst: here && s !== "clear" ? "co" : null, streamUrl: null, plume: false, camera: null, metrics: here ? metrics : [], devices: [],
      temp: here ? 21.5 : null, humidity: here ? 42 : null,
    };
  });
}

const DEMO_HEADLINE: Record<Safety, string> = {
  clear: "Have a nice day!",
  attention: "Rising CO levels in Kid’s bedroom",
  danger: "Evacuate Kid’s bedroom",
};

// ---------------------------------------------------------------- app

export default function App() {
  const hub = useHubConnection(!DEMO);
  const [page, setPage] = useState<Page>({ name: "home" });
  const [demoState, setDemoState] = useState<Safety>("clear");

  const connected = DEMO || hub.connected;
  const rooms = DEMO ? demoRooms(demoState) : hub.rooms;
  const state: Safety = DEMO ? demoState : (hub.overall?.level ?? "clear");
  const headline = DEMO ? DEMO_HEADLINE[demoState] : connected && hub.overall ? hub.overall.headline : "Connecting to the hub…";

  const onDial = () => {
    if (DEMO) setDemoState({ clear: "attention", attention: "danger", danger: "clear" }[demoState] as Safety);
  };

  // An alarm anywhere takes the screen back to the home dial
  useEffect(() => {
    if (state === "danger") setPage({ name: "home" });
  }, [state]);

  return (
    <div className="app-shell">
      <Sidebar page={page} go={setPage} />
      {page.name === "home" && (
        <Home
          state={state}
          headline={headline}
          rooms={rooms}
          connected={connected}
          onDial={onDial}
          openRoom={(room) => setPage({ name: "room", room })}
        />
      )}
      {page.name === "room" && <RoomDetail room={rooms.find((r) => r.id === page.room)} goBack={() => setPage({ name: "home" })} />}
      {page.name === "history" && <History events={DEMO ? [] : hub.events} connected={connected} />}
      {page.name === "devices" && <Devices devices={hub.devices} rooms={rooms} connected={connected} testAlarm={hub.testAlarm} reref={hub.reref} />}
      {!connected && <div className="hub-banner">Not connected to the hub · retrying</div>}
    </div>
  );
}
