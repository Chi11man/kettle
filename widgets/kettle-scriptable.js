// Kettle widget for Scriptable (iOS). Shows who's on the way, where to, and when they'll arrive.
//
// Sizes: Lock Screen rectangular and circular, Home Screen small (medium/large show the small layout).
// Widget parameter (optional): your own name, e.g. "Sam", so the other person's trip is shown first.
// Reads the public GET /status: no token needed. If STATUS_PUBLIC is ever set to false, this shows
// "Kettle needs a token" instead.

// Your Worker URL. `npm run configure` writes widgets/kettle-scriptable.local.js with it filled in.
const STATUS_URL = "https://kettle.<your-subdomain>.workers.dev/status";
const CACHE_MAX_AGE = 30 * 60; // seconds: show the last good answer this long if the network fails

const MODE_EMOJI = { drive: "🚗", walk: "🚶", transit: "🚇", train: "🚆" };
const COLORS = {
  enRoute: "#0f766e",
  late: "#d97706",
  cancelled: "#dc2626",
  arrived: "#16a34a",
  muted: "#8a9a98",
};

// ---------- data ----------

async function loadStatus() {
  const fm = FileManager.local();
  const cachePath = fm.joinPath(fm.cacheDirectory(), "kettle-status.json");
  try {
    const req = new Request(STATUS_URL);
    req.timeoutInterval = 10;
    req.headers = { accept: "application/json" };
    const data = await req.loadJSON();
    const code = req.response && req.response.statusCode;
    if (code === 401) return { error: "Kettle needs a token" };
    if (code !== 200 || !data || !Array.isArray(data.trips)) throw new Error("HTTP " + code);
    fm.writeString(cachePath, JSON.stringify({ fetchedAt: nowSec(), data }));
    return { data, stale: false };
  } catch (e) {
    if (fm.fileExists(cachePath)) {
      try {
        const cached = JSON.parse(fm.readString(cachePath));
        if (nowSec() - cached.fetchedAt <= CACHE_MAX_AGE) return { data: cached.data, stale: true };
      } catch (_) {}
    }
    return { error: "Can't reach Kettle" };
  }
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

/** Trips under way first (the other person's before your own), then recent arrivals. */
function orderTrips(trips, me) {
  const mineLast = (a, b) => (a.traveller.toLowerCase() === me ? 1 : 0) - (b.traveller.toLowerCase() === me ? 1 : 0);
  const active = trips.filter((t) => t.status !== "arrived").sort(mineLast);
  const arrived = trips.filter((t) => t.status === "arrived").sort(mineLast);
  return active.concat(arrived);
}

/** 0..1 through the journey: from leaving to the middle of the arrival window. */
function progress(t, now) {
  if (t.status === "arrived") return 1;
  if (t.etaEarly == null || t.etaLate == null) return null;
  const end = (t.etaEarly + t.etaLate) / 2;
  if (end <= t.leftAt) return 1;
  return Math.max(0, Math.min(1, (now - t.leftAt) / (end - t.leftAt)));
}

function stateColor(t) {
  return COLORS[t.status] || COLORS.enRoute;
}

/** The big line: the window, or a state when there isn't one. */
function mainText(t) {
  if (t.status === "arrived") return t.statusText; // "Arrived 18:52"
  if (t.status === "cancelled" || !t.window) return "Cancelled";
  return t.window;
}

/** The small line under it. */
function subText(t) {
  if (t.status === "arrived") return t.destinationName;
  if (t.status === "cancelled") return t.statusText; // "Train cancelled"
  return t.statusText; // "On the way", "Running late", "On the train · 7 min late"…
}

function hhmm(date) {
  const p = (n) => String(n).padStart(2, "0");
  return p(date.getHours()) + ":" + p(date.getMinutes());
}

// ---------- drawing ----------

function barImage(p, hex, width, height) {
  const dc = new DrawContext();
  dc.size = new Size(width, height);
  dc.opaque = false;
  dc.respectScreenScale = true;
  const r = height / 2;
  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, height), r, r);
  dc.addPath(track);
  dc.setFillColor(new Color(hex, 0.25));
  dc.fillPath();
  if (p != null && p > 0) {
    const fill = new Path();
    fill.addRoundedRect(new Rect(0, 0, Math.max(height, width * p), height), r, r);
    dc.addPath(fill);
    dc.setFillColor(new Color(hex, 1));
    dc.fillPath();
  }
  return dc.getImage();
}

/** Circular Lock Screen gauge: a progress ring with one or two lines of text inside. */
function ringImage(p, top, bottom, size) {
  const dc = new DrawContext();
  dc.size = new Size(size, size);
  dc.opaque = false;
  dc.respectScreenScale = true;
  const lw = 5;
  const c = size / 2;
  const r = c - lw / 2 - 1;

  const track = new Path();
  track.addEllipse(new Rect(c - r, c - r, 2 * r, 2 * r));
  dc.addPath(track);
  dc.setStrokeColor(new Color("#ffffff", 0.3));
  dc.setLineWidth(lw);
  dc.strokePath();

  if (p != null && p > 0) {
    const steps = Math.max(2, Math.round(60 * p));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = -Math.PI / 2 + (2 * Math.PI * p * i) / steps;
      pts.push(new Point(c + r * Math.cos(a), c + r * Math.sin(a)));
    }
    const arc = new Path();
    arc.addLines(pts);
    dc.addPath(arc);
    dc.setStrokeColor(new Color("#ffffff", 1));
    dc.setLineWidth(lw);
    dc.strokePath();
  }

  dc.setTextColor(new Color("#ffffff", 1));
  dc.setTextAlignedCenter();
  if (bottom) {
    dc.setFont(Font.boldSystemFont(size * 0.25));
    dc.drawTextInRect(top, new Rect(0, size * 0.2, size, size * 0.34));
    dc.setFont(Font.systemFont(size * 0.17));
    dc.drawTextInRect(bottom, new Rect(0, size * 0.52, size, size * 0.26));
  } else {
    dc.setFont(Font.boldSystemFont(size * 0.3));
    dc.drawTextInRect(top, new Rect(0, size * 0.31, size, size * 0.4));
  }
  return dc.getImage();
}

function addText(container, text, font, color, opts) {
  const t = container.addText(text);
  t.font = font;
  if (color) t.textColor = color;
  t.lineLimit = (opts && opts.lines) || 1;
  t.minimumScaleFactor = (opts && opts.scale) || 0.7;
  return t;
}

// ---------- layouts ----------

function lockRectangular(w, state, trips) {
  if (state.error) {
    addText(w, "Kettle", Font.boldSystemFont(14));
    addText(w, state.error, Font.systemFont(13));
    return;
  }
  if (!trips.length) {
    addText(w, "Kettle", Font.boldSystemFont(14));
    addText(w, "No one on the way", Font.systemFont(14));
    return;
  }
  const t = trips[0];
  const head = addText(w, (MODE_EMOJI[t.mode] || "") + " " + t.traveller + " → " + t.destinationName, Font.semiboldSystemFont(13));
  head.minimumScaleFactor = 0.6;
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addText(row, mainText(t), Font.boldSystemFont(18), null, { scale: 0.6 });
  if (t.status === "late" || trips.length > 1) {
    row.addSpacer(6);
    addText(row, t.status === "late" ? "late" : "+" + (trips.length - 1), Font.semiboldSystemFont(12));
  }
  w.addSpacer(3);
  const p = progress(t, nowSec());
  if (p != null) {
    const img = w.addImage(barImage(p, "#ffffff", 150, 5));
    img.imageSize = new Size(150, 5);
  } else {
    addText(w, subText(t), Font.systemFont(12));
  }
}

function lockCircular(w, state, trips) {
  w.addAccessoryWidgetBackground = true;
  let img;
  if (state.error) img = ringImage(null, "!", null, 64);
  else if (!trips.length) img = ringImage(null, "–", null, 64);
  else {
    const t = trips[0];
    const p = progress(t, nowSec());
    if (t.status === "arrived") img = ringImage(1, "✓", t.traveller.slice(0, 6), 64);
    else if (t.status === "cancelled" || !t.window) img = ringImage(null, "✕", t.traveller.slice(0, 6), 64);
    else img = ringImage(p, t.window.split("–")[0], t.status === "late" ? "late" : t.traveller.slice(0, 6), 64);
  }
  const stack = w.addStack();
  stack.addSpacer();
  const wi = stack.addImage(img);
  wi.imageSize = new Size(58, 58);
  stack.addSpacer();
}

function homeSmall(w, state, trips) {
  w.backgroundColor = Color.dynamic(new Color("#ffffff"), new Color("#17211f"));
  w.setPadding(14, 14, 12, 14);
  const text = Color.dynamic(new Color("#14201f"), new Color("#eef4f3"));
  const muted = new Color(COLORS.muted);

  const title = w.addStack();
  title.layoutHorizontally();
  addText(title, "KETTLE", Font.semiboldSystemFont(11), muted);
  title.addSpacer();
  if (state.stale) addText(title, "offline", Font.systemFont(11), muted);
  w.addSpacer(6);

  if (state.error || !trips.length) {
    w.addSpacer();
    addText(w, state.error || "No one on the way", Font.semiboldSystemFont(16), text, { lines: 2 });
    w.addSpacer();
    addText(w, "Updated " + hhmm(new Date()), Font.systemFont(11), muted);
    return;
  }

  const t = trips[0];
  const color = new Color(stateColor(t));
  addText(w, (MODE_EMOJI[t.mode] || "") + " " + t.traveller, Font.semiboldSystemFont(15), text);
  addText(w, "→ " + t.destinationName, Font.systemFont(14), text);
  w.addSpacer(4);
  addText(w, mainText(t), Font.boldSystemFont(t.window && t.status !== "arrived" ? 24 : 20), t.status === "enRoute" ? text : color, { scale: 0.5 });
  w.addSpacer(6);
  const p = progress(t, nowSec());
  const bar = w.addImage(barImage(p == null ? 0 : p, stateColor(t), 130, 6));
  bar.imageSize = new Size(130, 6);
  w.addSpacer(6);
  addText(w, subText(t), Font.semiboldSystemFont(12), t.status === "enRoute" ? muted : color, { scale: 0.6 });
  w.addSpacer();
  const more = trips.length > 1 ? " · +" + (trips.length - 1) + " more" : "";
  addText(w, t.leftText + more, Font.systemFont(11), muted);
}

// ---------- main ----------

const family = config.widgetFamily || "small";
const me = ((typeof args !== "undefined" && args.widgetParameter) || "").trim().toLowerCase();
const state = await loadStatus();
const trips = state.data ? orderTrips(state.data.trips, me) : [];

const widget = new ListWidget();
if (family === "accessoryRectangular") lockRectangular(widget, state, trips);
else if (family === "accessoryCircular") lockCircular(widget, state, trips);
else homeSmall(widget, state, trips);

// iOS decides when widgets refresh; this asks for sooner updates while someone is travelling.
const travelling = trips.some((t) => t.status !== "arrived");
widget.refreshAfterDate = new Date(Date.now() + (travelling ? 5 : 15) * 60 * 1000);

if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentSmall();
}
Script.complete();
