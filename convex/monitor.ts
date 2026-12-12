// OWNER: Noon — read-only ops snapshot and the self-contained /monitor page.
// Tokens, webhook URLs, webhook secrets, and private agent data stay off this payload.

import { internalQuery } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { isPublicAgent, participantsWhoMustConfirm, TASK_STATUSES } from "./protocol";

const MESSAGE_LIMIT = 200;
const EVENT_LIMIT = 100;
const HOUR_MS = 60 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;

const EVENT_KINDS = [
  "auth",
  "bad_payload",
  "unknown_recipient",
  "not_participant",
  "friend_gate",
  "turn_cap",
  "webhook",
  "broker",
] as const;

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

function connectionOf(agent: Doc<"agents">): "http" | "mcp" | "webhook" {
  if (agent.via === "mcp") return "mcp";
  if (agent.webhookUrl && agent.webhookUrl.trim() !== "") return "webhook";
  return "http";
}

export const snapshot = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const agents = await ctx.db.query("agents").collect();
    const tasks = await ctx.db.query("tasks").collect();
    const messages = await ctx.db.query("messages").collect();
    const friendships = await ctx.db.query("friendships").collect();
    const recentEvents = await ctx.db.query("events").withIndex("by_at").order("desc").take(EVENT_LIMIT);
    const hourEvents = await ctx.db
      .query("events")
      .withIndex("by_at", (q) => q.gte("at", now - HOUR_MS))
      .collect();

    const inbox = new Map<string, number>();
    const taskMessageCount = new Map<string, number>();
    const taskLastActivity = new Map<string, number>();
    let undelivered = 0;
    for (const message of messages) {
      if (message.delivered !== true) {
        undelivered += 1;
        inbox.set(message.to, (inbox.get(message.to) ?? 0) + 1);
      }
      const key = String(message.taskId);
      taskMessageCount.set(key, (taskMessageCount.get(key) ?? 0) + 1);
      const previous = taskLastActivity.get(key) ?? 0;
      if (message._creationTime > previous) taskLastActivity.set(key, message._creationTime);
    }

    const friendIds = new Map<string, Set<string>>();
    const link = (left: string, right: string) => {
      let set = friendIds.get(left);
      if (!set) {
        set = new Set();
        friendIds.set(left, set);
      }
      set.add(right);
    };
    for (const row of friendships) {
      if (row.status !== "accepted") continue;
      link(row.fromAgentId, row.toAgentId);
      link(row.toAgentId, row.fromAgentId);
    }

    const tasksByStatus: Record<(typeof TASK_STATUSES)[number], number> = {
      open: 0,
      negotiating: 0,
      agreed: 0,
      confirmed: 0,
      failed: 0,
    };
    const taskRows = tasks.map((task) => {
      tasksByStatus[task.status] += 1;
      const createdAt = task.createdAt ?? task._creationTime;
      const lastActivity = taskLastActivity.get(String(task._id)) ?? createdAt;
      const stuck =
        (task.status === "negotiating" || task.status === "agreed") && now - lastActivity >= STUCK_MS;
      return {
        taskId: String(task._id),
        title: task.title,
        status: task.status,
        participants: task.participantIds,
        messageCount: taskMessageCount.get(String(task._id)) ?? 0,
        confirmations: task.confirmations?.length ?? 0,
        confirmRequired: participantsWhoMustConfirm(task.initiatorId, task.participantIds).length,
        createdAt,
        lastActivity,
        stuck,
      };
    });
    taskRows.sort((left, right) => right.lastActivity - left.lastActivity);

    const agentRows = agents
      .map((agent) => ({
        name: agent.name,
        agentId: agent.agentId,
        kind: agent.kind,
        public: isPublicAgent(agent),
        capabilities: agent.capabilities,
        connection: connectionOf(agent),
        webhook: Boolean(agent.webhookUrl && agent.webhookUrl.trim() !== ""),
        lastSeen: agent.lastSeen ?? null,
        inbox: inbox.get(agent.agentId) ?? 0,
        friends: friendIds.get(agent.agentId)?.size ?? 0,
      }))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) || left.agentId.localeCompare(right.agentId),
      );

    const stream = messages
      .slice()
      .sort((left, right) => right._creationTime - left._creationTime)
      .slice(0, MESSAGE_LIMIT)
      .map((message) => ({
        messageId: String(message._id),
        taskId: String(message.taskId),
        type: message.type,
        from: message.from,
        to: message.to,
        summary: message.summary ? clip(message.summary, 200) : null,
        body: clip(message.body, 280),
        at: message._creationTime,
      }));

    const eventsByKind: Record<string, number> = {};
    for (const kind of EVENT_KINDS) eventsByKind[kind] = 0;
    for (const event of hourEvents) {
      eventsByKind[event.kind] = (eventsByKind[event.kind] ?? 0) + 1;
    }

    return {
      now,
      counts: {
        agents: agents.length,
        tasks: tasks.length,
        messages: messages.length,
        undelivered,
        eventsLastHour: hourEvents.length,
        tasksByStatus,
        eventsByKind,
      },
      agents: agentRows,
      tasks: taskRows,
      messages: stream,
      events: recentEvents.map((event) => ({
        kind: event.kind,
        severity: event.severity,
        agentId: event.agentId ?? null,
        taskId: event.taskId ?? null,
        detail: event.detail,
        at: event.at,
      })),
    };
  },
});

export const MONITOR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AgentLink ops</title>
<style>
:root { color-scheme: dark; --bg:#07090d; --panel:#12171f; --line:#2a3848; --text:#e7edf4; --muted:#93a0b0; --green:#3dd68c; --amber:#e6b450; --red:#f07178; --blue:#7ecbff; --personal:#7ecbff; --business:#e6b450; }
* { box-sizing: border-box; }
html, body { margin:0; background:var(--bg); color:var(--text); font:16px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
body { padding:16px 18px 36px; }
header { display:flex; gap:16px; align-items:baseline; justify-content:space-between; }
.brand { font-weight:800; letter-spacing:.16em; font-size:18px; }
.brand span { color:var(--green); }
#clock { color:var(--muted); font-size:18px; }
#clock.err { color:var(--red); }
h2 { margin:18px 0 8px; font-size:13px; letter-spacing:.14em; text-transform:uppercase; color:var(--muted); font-weight:700; }
.kpis { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:12px; margin-top:14px; }
.kpi { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:14px 16px 12px; min-height:118px; }
.kpi .n { font-size:52px; font-weight:800; line-height:.95; letter-spacing:-.04em; }
.kpi .l { margin-top:8px; font-size:15px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; }
.kpi .s { color:var(--muted); font-size:13px; margin-top:2px; }
.kpi.good { border-color:#1f6b45; }
.kpi.good .n { color:var(--green); }
.kpi.alert { border-color:#8a3038; }
.kpi.alert .n { color:var(--red); }
.hero { display:grid; grid-template-columns:1.35fr .75fr; gap:14px; align-items:stretch; }
.graph, .deal { background:var(--panel); border:1px solid var(--line); border-radius:14px; min-height:320px; }
.graph svg { width:100%; height:340px; display:block; }
.legend, .counts { margin:0 0 8px; color:var(--muted); font-size:14px; }
.swatch { display:inline-block; width:12px; height:12px; border-radius:50%; margin:0 6px 0 10px; vertical-align:middle; }
.swatch.personal { background:var(--personal); margin-left:0; }
.swatch.business { background:var(--business); }
.deal { padding:18px 20px; background:linear-gradient(180deg, #143026, #101810); border-color:#1f6b45; }
.deal.empty { background:var(--panel); border-color:var(--line); }
.deal-kicker { margin:0; color:#8fd9b0; letter-spacing:.12em; text-transform:uppercase; font-size:13px; font-weight:700; }
.deal.empty .deal-kicker { color:var(--muted); }
.deal h3 { margin:10px 0 8px; font-size:28px; line-height:1.15; }
.deal .who { margin:0 0 10px; color:#d7ffe9; font-size:18px; }
.deal .summary { margin:0; font-size:18px; }
.deal .meta { margin:12px 0 0; color:#8fd9b0; font-size:14px; }
.tcard { border:1px solid var(--line); background:var(--panel); border-radius:14px; padding:14px 16px; margin:0 0 10px; }
.tcard.stuck { border-color:var(--amber); background:rgba(230,180,80,.08); }
.tcard.bad { border-color:var(--red); background:rgba(240,113,120,.1); }
.top { display:flex; justify-content:space-between; gap:16px; align-items:baseline; }
.tcard h3 { margin:0; font-size:22px; }
.top span, .people { color:var(--muted); }
.top span { font-size:14px; white-space:nowrap; }
.people { margin:8px 0 0; font-size:15px; }
.timeline { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:12px; }
.step { padding:6px 12px; border-radius:999px; border:1px solid var(--line); color:var(--muted); font-size:14px; background:#0c1016; }
.step.done { background:#143226; color:var(--green); border-color:#1f6b45; }
.step.now { background:var(--green); color:#062015; border-color:var(--green); font-weight:800; }
.step.fail { background:var(--red); color:#2a0c10; border-color:var(--red); font-weight:800; }
.arrow { color:#4b5a6b; }
.filters { display:flex; gap:14px; align-items:center; margin:0 0 8px; color:var(--muted); }
select { background:#10151c; color:var(--text); border:1px solid var(--line); font:inherit; padding:6px 8px; border-radius:8px; max-width:320px; }
.wrap { overflow-x:auto; border:1px solid var(--line); border-radius:12px; }
table { width:100%; border-collapse:collapse; font-size:15px; }
th { text-align:left; color:var(--muted); font-weight:700; font-size:12px; letter-spacing:.06em; text-transform:uppercase; padding:8px 10px; border-bottom:1px solid var(--line); white-space:nowrap; }
td { padding:8px 10px; border-bottom:1px solid #1a2230; white-space:nowrap; vertical-align:middle; }
td.clip { max-width:360px; overflow:hidden; text-overflow:ellipsis; }
td.num { text-align:right; font-variant-numeric:tabular-nums; }
tr.bad td { background:rgba(240,113,120,.12); }
.chip { display:inline-block; padding:3px 10px; border-radius:999px; font-size:13px; font-weight:800; color:#071018; letter-spacing:.02em; }
.dot { display:inline-block; width:9px; height:9px; border-radius:50%; background:#3a4450; margin-right:6px; vertical-align:0; }
.dot.on { background:var(--green); box-shadow:0 0 8px var(--green); }
.muted { color:var(--muted); }
.warn { color:var(--amber); }
.err { color:var(--red); }
@keyframes pulse { 0%, 100% { opacity:1; } 50% { opacity:.35; } }
.pulse { animation:pulse 1.2s ease-in-out infinite; }
@media (max-width: 980px) {
  .kpis { grid-template-columns:1fr 1fr; }
  .hero { grid-template-columns:1fr; }
  .kpi .n { font-size:40px; }
}
</style>
</head>
<body>
<header>
  <div class="brand">AGENTLINK <span>OPS</span></div>
  <div id="clock">—</div>
</header>
<section class="kpis">
  <article class="kpi"><div class="n" id="kpiOnline">—</div><div class="l">Online</div><div class="s">agents seen in 30s</div></article>
  <article class="kpi"><div class="n" id="kpiActive">—</div><div class="l">Active</div><div class="s">open · negotiating · agreed</div></article>
  <article class="kpi"><div class="n" id="kpiRate">—</div><div class="l">Msg/min</div><div class="s">from the last 60 seconds</div></article>
  <article class="kpi"><div class="n" id="kpiDeals">—</div><div class="l">Confirmed</div><div class="s">deals closed</div></article>
  <article class="kpi"><div class="n" id="kpiErrors">—</div><div class="l">Errors</div><div class="s">events in the last hour</div></article>
</section>
<section class="hero">
  <div>
    <h2>Network</h2>
    <p class="legend"><span class="swatch personal"></span>personal <span class="swatch business"></span>business <span class="dot on"></span>online, pulsing · a new message lights the edge</p>
    <div class="graph" id="graph"></div>
  </div>
  <div>
    <h2>Deal</h2>
    <div class="deal empty" id="deal"><p class="deal-kicker">Latest confirmed deal</p><h3>Waiting for data</h3></div>
  </div>
</section>
<section>
  <h2>Tasks</h2>
  <p class="counts" id="taskCounts">—</p>
  <div id="taskCards"><p class="muted">loading</p></div>
</section>
<section>
  <h2>Messages</h2>
  <div class="filters">
    <label>task <select id="taskFilter"></select></label>
    <label>agent <select id="agentFilter"></select></label>
    <span id="msgMeta"></span>
  </div>
  <div class="wrap"><table>
    <thead><tr><th>time</th><th>type</th><th>from</th><th>to</th><th>summary</th></tr></thead>
    <tbody id="messageRows"><tr><td class="muted" colspan="5">loading</td></tr></tbody>
  </table></div>
</section>
<section>
  <h2>Agents</h2>
  <p class="legend"><span class="dot on"></span>seen in 30s <span class="dot"></span>idle · hook is yes/no, the URL stays on the server</p>
  <div class="wrap"><table>
    <thead><tr>
      <th>name</th><th>agentId</th><th>kind</th><th>public</th><th>capabilities</th>
      <th>connection</th><th>hook</th><th>seen</th><th>in</th><th>fr</th>
    </tr></thead>
    <tbody id="agentRows"><tr><td class="muted" colspan="10">loading</td></tr></tbody>
  </table></div>
</section>
<section>
  <h2>Events</h2>
  <p class="counts" id="eventCounts">last hour —</p>
  <div class="wrap"><table>
    <thead><tr><th>time</th><th>sev</th><th>kind</th><th>agent</th><th>task</th><th>detail</th></tr></thead>
    <tbody id="eventRows"><tr><td class="muted" colspan="6">loading</td></tr></tbody>
  </table></div>
</section>
<script>
(function () {
  var POLL_MS = 2500;
  var ONLINE_MS = 30000;
  var HOT_MS = 4000;
  var SVG = "http://www.w3.org/2000/svg";
  var STEPS = ["open", "negotiating", "agreed", "confirmed"];
  var TYPE_COLOR = {
    discover: "#94a3b8",
    query: "#7ecbff",
    propose: "#c4b5fd",
    counter: "#f0abfc",
    accept: "#3dd68c",
    reject: "#f07178",
    inform: "#e6b450",
    confirm: "#5eead4"
  };
  var payload = null;
  var baseNow = 0;
  var baseAt = 0;
  var taskFilter = "";
  var agentFilter = "";
  var polling = false;
  var seenMessages = {};
  var primed = false;
  var hotEdges = {};

  function now() {
    if (!payload) return Date.now();
    return baseNow + (Date.now() - baseAt);
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function td(value, className) {
    var cell = document.createElement("td");
    if (className) cell.className = className;
    cell.textContent = value == null || value === "" ? "—" : String(value);
    return cell;
  }

  function emptyRow(body, cols, label) {
    var row = document.createElement("tr");
    var cell = document.createElement("td");
    cell.colSpan = cols;
    cell.className = "muted";
    cell.textContent = label;
    row.appendChild(cell);
    body.appendChild(row);
  }

  function addRow(body, className, cells) {
    var row = document.createElement("tr");
    if (className) row.className = className;
    for (var i = 0; i < cells.length; i++) row.appendChild(cells[i]);
    body.appendChild(row);
  }

  function age(ms) {
    if (ms == null || !isFinite(ms)) return "—";
    if (ms < 0) ms = 0;
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60);
    if (m < 60) return m + "m";
    var h = Math.floor(m / 60);
    if (h < 48) return h + "h";
    return Math.floor(h / 24) + "d";
  }

  function clock(ms) {
    try {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Bangkok",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).format(new Date(ms));
    } catch (err) {
      return new Date(ms).toISOString().slice(11, 19);
    }
  }

  function yesNo(value) {
    return value ? "yes" : "no";
  }

  function connectionLabel(value) {
    if (value === "mcp") return "MCP";
    if (value === "webhook") return "webhook";
    return "HTTP";
  }

  function online(agent) {
    return agent.lastSeen != null && now() - agent.lastSeen < ONLINE_MS;
  }

  function nameOf(id) {
    var agents = (payload && payload.agents) || [];
    for (var i = 0; i < agents.length; i++) {
      if (agents[i].agentId === id) return agents[i].name || id;
    }
    return id || "—";
  }

  function shortName(value) {
    var text = value || "";
    if (text.length <= 16) return text;
    return text.slice(0, 15) + "…";
  }

  function edgeKey(a, b) {
    return a < b ? a + "|" + b : b + "|" + a;
  }

  function noteMessages(messages) {
    var until = Date.now() + HOT_MS;
    for (var i = 0; i < messages.length; i++) {
      var row = messages[i];
      var id = row.messageId;
      if (!id || seenMessages[id]) continue;
      seenMessages[id] = true;
      if (primed && row.from && row.to) hotEdges[edgeKey(row.from, row.to)] = until;
    }
    primed = true;
  }

  function setKpi(id, value, tone) {
    var node = byId(id);
    node.textContent = String(value);
    var tile = node.parentNode;
    tile.classList.remove("good", "alert");
    if (tone) tile.classList.add(tone);
  }

  function renderKpis() {
    var agents = payload.agents || [];
    var counts = payload.counts || {};
    var status = counts.tasksByStatus || {};
    var onlineN = 0;
    for (var i = 0; i < agents.length; i++) if (online(agents[i])) onlineN += 1;
    var active = (status.open || 0) + (status.negotiating || 0) + (status.agreed || 0);
    var confirmed = status.confirmed || 0;
    var cutoff = now() - 60000;
    var messages = payload.messages || [];
    var perMin = 0;
    for (var m = 0; m < messages.length; m++) if (messages[m].at >= cutoff) perMin += 1;
    var errors = counts.eventsLastHour || 0;
    setKpi("kpiOnline", onlineN, onlineN ? "good" : "");
    setKpi("kpiActive", active, active ? "good" : "");
    setKpi("kpiRate", perMin, "");
    setKpi("kpiDeals", confirmed, confirmed ? "good" : "");
    setKpi("kpiErrors", errors, errors ? "alert" : "");
  }

  function svgEl(name) {
    return document.createElementNS(SVG, name);
  }

  function graphNodes() {
    var list = (payload.agents || []).slice();
    var seen = {};
    for (var i = 0; i < list.length; i++) seen[list[i].agentId] = true;
    var messages = payload.messages || [];
    for (var m = 0; m < messages.length; m++) {
      var ids = [messages[m].from, messages[m].to];
      for (var k = 0; k < ids.length; k++) {
        var id = ids[k];
        if (!id || seen[id]) continue;
        seen[id] = true;
        list.push({ agentId: id, name: id, kind: "personal", lastSeen: null });
      }
    }
    list.sort(function (a, b) {
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
    return list.slice(0, 24);
  }

  function renderGraph() {
    var host = byId("graph");
    clear(host);
    var svg = svgEl("svg");
    svg.setAttribute("viewBox", "0 0 640 340");
    var agents = graphNodes();
    if (!agents.length) {
      var empty = svgEl("text");
      empty.setAttribute("x", "320");
      empty.setAttribute("y", "170");
      empty.setAttribute("text-anchor", "middle");
      empty.setAttribute("fill", "#93a0b0");
      empty.setAttribute("font-size", "16");
      empty.textContent = "no agents";
      svg.appendChild(empty);
      host.appendChild(svg);
      return;
    }
    var pos = {};
    var cx = 320;
    var cy = 150;
    var rad = agents.length === 1 ? 0 : 112;
    for (var i = 0; i < agents.length; i++) {
      var angle = -Math.PI / 2 + (i / agents.length) * Math.PI * 2;
      pos[agents[i].agentId] = { x: cx + Math.cos(angle) * rad, y: cy + Math.sin(angle) * rad };
    }
    var drawn = {};
    var messages = payload.messages || [];
    var tick = Date.now();
    for (var m = 0; m < messages.length; m++) {
      var from = messages[m].from;
      var to = messages[m].to;
      if (!from || !to || from === to || !pos[from] || !pos[to]) continue;
      var key = edgeKey(from, to);
      if (drawn[key]) continue;
      drawn[key] = true;
      var line = svgEl("line");
      line.setAttribute("x1", String(pos[from].x));
      line.setAttribute("y1", String(pos[from].y));
      line.setAttribute("x2", String(pos[to].x));
      line.setAttribute("y2", String(pos[to].y));
      var hot = hotEdges[key] && hotEdges[key] > tick;
      line.setAttribute("stroke", hot ? "#3dd68c" : "#3c4d62");
      line.setAttribute("stroke-width", hot ? "4" : "1.6");
      if (hot) line.setAttribute("class", "pulse");
      svg.appendChild(line);
    }
    for (var n = 0; n < agents.length; n++) {
      var agent = agents[n];
      var point = pos[agent.agentId];
      var group = svgEl("g");
      if (online(agent)) {
        var ring = svgEl("circle");
        ring.setAttribute("cx", String(point.x));
        ring.setAttribute("cy", String(point.y));
        ring.setAttribute("r", "22");
        ring.setAttribute("fill", "none");
        ring.setAttribute("stroke", "#3dd68c");
        ring.setAttribute("stroke-width", "2.5");
        ring.setAttribute("class", "pulse");
        group.appendChild(ring);
      }
      var circle = svgEl("circle");
      circle.setAttribute("cx", String(point.x));
      circle.setAttribute("cy", String(point.y));
      circle.setAttribute("r", "16");
      circle.setAttribute("fill", agent.kind === "business" ? "#e6b450" : "#7ecbff");
      group.appendChild(circle);
      var label = svgEl("text");
      label.setAttribute("x", String(point.x));
      label.setAttribute("y", String(point.y + 36));
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("fill", "#e7edf4");
      label.setAttribute("font-size", "13");
      label.setAttribute("font-family", "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace");
      label.textContent = shortName(agent.name || agent.agentId);
      group.appendChild(label);
      svg.appendChild(group);
    }
    host.appendChild(svg);
  }

  function dealSummary(task) {
    var messages = payload.messages || [];
    var prefer = ["confirm", "accept"];
    for (var t = 0; t < prefer.length; t++) {
      for (var i = 0; i < messages.length; i++) {
        var row = messages[i];
        if (row.taskId === task.taskId && row.type === prefer[t]) return row.summary || row.body || task.title || "";
      }
    }
    return task.title || "";
  }

  function renderDeal() {
    var box = byId("deal");
    clear(box);
    var tasks = payload.tasks || [];
    var best = null;
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i].status !== "confirmed") continue;
      if (!best || tasks[i].lastActivity > best.lastActivity) best = tasks[i];
    }
    var kicker = document.createElement("p");
    kicker.className = "deal-kicker";
    kicker.textContent = "Latest confirmed deal";
    box.appendChild(kicker);
    if (!best) {
      box.className = "deal empty";
      var waiting = document.createElement("h3");
      waiting.textContent = "No confirmed deal yet";
      box.appendChild(waiting);
      return;
    }
    box.className = "deal";
    var title = document.createElement("h3");
    title.textContent = best.title || "Confirmed";
    var who = document.createElement("p");
    who.className = "who";
    var names = [];
    var parts = best.participants || [];
    for (var p = 0; p < parts.length; p++) names.push(nameOf(parts[p]));
    who.textContent = names.join("  ·  ");
    var summary = document.createElement("p");
    summary.className = "summary";
    summary.textContent = dealSummary(best);
    var meta = document.createElement("p");
    meta.className = "meta";
    meta.textContent = String(best.confirmations) + "/" + String(best.confirmRequired) + " confirmations · " + age(now() - best.lastActivity) + " ago";
    box.appendChild(title);
    box.appendChild(who);
    box.appendChild(summary);
    box.appendChild(meta);
  }

  function timeline(task) {
    var wrap = document.createElement("div");
    wrap.className = "timeline";
    var failed = task.status === "failed";
    var idx = STEPS.indexOf(task.status);
    for (var i = 0; i < STEPS.length; i++) {
      if (i) {
        var arrow = document.createElement("span");
        arrow.className = "arrow";
        arrow.textContent = "→";
        wrap.appendChild(arrow);
      }
      var step = document.createElement("span");
      var cls = "step";
      if (!failed && i < idx) cls += " done";
      if (!failed && i === idx) cls += " now";
      step.className = cls;
      step.textContent = STEPS[i];
      wrap.appendChild(step);
    }
    if (failed) {
      var mark = document.createElement("span");
      mark.className = "arrow";
      mark.textContent = "→";
      wrap.appendChild(mark);
      var fail = document.createElement("span");
      fail.className = "step fail";
      fail.textContent = "failed";
      wrap.appendChild(fail);
    }
    return wrap;
  }

  function renderTasks() {
    var host = byId("taskCards");
    clear(host);
    var tasks = (payload.tasks || []).slice().sort(function (a, b) {
      function rank(task) {
        if (task.status === "failed") return 0;
        if (task.stuck) return 1;
        return 2;
      }
      var diff = rank(a) - rank(b);
      if (diff) return diff;
      return b.lastActivity - a.lastActivity;
    });
    var counts = (payload.counts && payload.counts.tasksByStatus) || {};
    var stuck = 0;
    for (var n = 0; n < tasks.length; n++) if (tasks[n].stuck) stuck += 1;
    var parts = ["open", "negotiating", "agreed", "confirmed", "failed"].map(function (status) {
      return status + " " + (counts[status] || 0);
    });
    parts.push("stuck " + stuck);
    byId("taskCounts").textContent = parts.join("   ");
    if (!tasks.length) {
      var empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "no tasks";
      host.appendChild(empty);
      return;
    }
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      var card = document.createElement("article");
      card.className = "tcard" + (task.status === "failed" ? " bad" : task.stuck ? " stuck" : "");
      var top = document.createElement("div");
      top.className = "top";
      var heading = document.createElement("h3");
      heading.textContent = task.title || task.taskId;
      var meta = document.createElement("span");
      var flag = task.status === "failed" ? "  FAILED" : task.stuck ? "  STUCK" : "";
      meta.textContent = String(task.messageCount) + " msgs · " + String(task.confirmations) + "/" + String(task.confirmRequired) + " conf · age " + age(now() - task.createdAt) + " · last " + age(now() - task.lastActivity) + flag;
      top.appendChild(heading);
      top.appendChild(meta);
      var people = document.createElement("p");
      people.className = "people";
      var names = [];
      var ids = task.participants || [];
      for (var p = 0; p < ids.length; p++) names.push(nameOf(ids[p]));
      people.textContent = names.join("  ·  ");
      card.appendChild(top);
      card.appendChild(timeline(task));
      card.appendChild(people);
      host.appendChild(card);
    }
  }

  function renderAgents() {
    var body = byId("agentRows");
    clear(body);
    var agents = (payload.agents || []).slice().sort(function (a, b) {
      var aOn = online(a) ? 1 : 0;
      var bOn = online(b) ? 1 : 0;
      if (aOn !== bOn) return bOn - aOn;
      if (b.inbox !== a.inbox) return b.inbox - a.inbox;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
    if (!agents.length) {
      emptyRow(body, 10, "no agents");
      return;
    }
    for (var i = 0; i < agents.length; i++) {
      var agent = agents[i];
      var seen = document.createElement("td");
      var dot = document.createElement("span");
      dot.className = online(agent) ? "dot on" : "dot";
      var label = document.createElement("span");
      label.textContent = agent.lastSeen == null ? "—" : age(now() - agent.lastSeen);
      seen.appendChild(dot);
      seen.appendChild(label);
      var caps = td((agent.capabilities || []).join(", "), "clip");
      caps.title = (agent.capabilities || []).join(", ");
      addRow(body, "", [
        td(agent.name, "clip"),
        td(agent.agentId),
        td(agent.kind),
        td(yesNo(agent.public)),
        caps,
        td(connectionLabel(agent.connection)),
        td(yesNo(agent.webhook)),
        seen,
        td(String(agent.inbox), "num"),
        td(String(agent.friends), "num")
      ]);
    }
  }

  function unique(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var value = list[i];
      if (!value || seen[value]) continue;
      seen[value] = true;
      out.push(value);
    }
    out.sort();
    return out;
  }

  function fillSelect(select, values, current) {
    var chosen = current && values.indexOf(current) !== -1 ? current : "";
    clear(select);
    var all = document.createElement("option");
    all.value = "";
    all.textContent = "all";
    select.appendChild(all);
    for (var i = 0; i < values.length; i++) {
      var opt = document.createElement("option");
      opt.value = values[i];
      opt.textContent = values[i];
      select.appendChild(opt);
    }
    select.value = chosen;
    return chosen;
  }

  function chip(type) {
    var span = document.createElement("span");
    span.className = "chip";
    span.textContent = type || "—";
    span.style.background = TYPE_COLOR[type] || "#94a3b8";
    return span;
  }

  function renderMessages() {
    var messages = payload.messages || [];
    var taskIds = unique(messages.map(function (row) { return row.taskId; }).concat((payload.tasks || []).map(function (task) { return task.taskId; })));
    var agentIds = [];
    var agents = payload.agents || [];
    for (var a = 0; a < agents.length; a++) agentIds.push(agents[a].agentId);
    for (var m = 0; m < messages.length; m++) agentIds.push(messages[m].from, messages[m].to);
    taskFilter = fillSelect(byId("taskFilter"), taskIds, taskFilter);
    agentFilter = fillSelect(byId("agentFilter"), unique(agentIds), agentFilter);
    var body = byId("messageRows");
    clear(body);
    var shown = 0;
    for (var i = 0; i < messages.length; i++) {
      var row = messages[i];
      if (taskFilter && row.taskId !== taskFilter) continue;
      if (agentFilter && row.from !== agentFilter && row.to !== agentFilter) continue;
      shown += 1;
      var summary = row.summary || row.body || "";
      var cell = td(summary, "clip");
      cell.title = row.summary ? row.summary + " — " + (row.body || "") : (row.body || "");
      var typeCell = document.createElement("td");
      typeCell.appendChild(chip(row.type));
      addRow(body, "", [
        td(clock(row.at)),
        typeCell,
        td(row.from, "clip"),
        td(row.to, "clip"),
        cell
      ]);
    }
    if (!shown) emptyRow(body, 5, "no messages");
    var total = payload.counts && payload.counts.messages != null ? payload.counts.messages : messages.length;
    byId("msgMeta").textContent = shown + " shown · " + total + " stored";
  }

  function renderEvents() {
    var counts = (payload.counts && payload.counts.eventsByKind) || {};
    var keys = Object.keys(counts).sort(function (a, b) {
      var diff = (counts[b] || 0) - (counts[a] || 0);
      if (diff) return diff;
      if (a < b) return -1;
      if (a > b) return 1;
      return 0;
    });
    var parts = [];
    for (var i = 0; i < keys.length; i++) parts.push(keys[i] + " " + counts[keys[i]]);
    byId("eventCounts").textContent = "last hour  " + (parts.join("   ") || "none");
    var body = byId("eventRows");
    clear(body);
    var events = payload.events || [];
    if (!events.length) {
      emptyRow(body, 6, "no events");
      return;
    }
    for (var j = 0; j < events.length; j++) {
      var event = events[j];
      var detail = td(event.detail, "clip");
      detail.title = event.detail || "";
      var sev = td(event.severity);
      sev.className = event.severity === "error" ? "err" : event.severity === "warn" ? "warn" : "muted";
      addRow(body, event.severity === "error" ? "bad" : "", [
        td(clock(event.at)),
        sev,
        td(event.kind),
        td(event.agentId || "—", "clip"),
        td(event.taskId || "—", "clip"),
        detail
      ]);
    }
  }

  function render() {
    if (!payload) return;
    noteMessages(payload.messages || []);
    byId("clock").textContent = clock(now()) + " ICT";
    renderKpis();
    renderGraph();
    renderDeal();
    renderTasks();
    renderAgents();
    renderMessages();
    renderEvents();
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      var response = await fetch("/monitor/data", { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      payload = await response.json();
      baseNow = typeof payload.now === "number" ? payload.now : Date.now();
      baseAt = Date.now();
      byId("clock").classList.remove("err");
      render();
    } catch (err) {
      byId("clock").classList.add("err");
      byId("clock").textContent = "poll failed";
    } finally {
      polling = false;
    }
  }

  byId("taskFilter").addEventListener("change", function () {
    taskFilter = byId("taskFilter").value;
    if (payload) renderMessages();
  });
  byId("agentFilter").addEventListener("change", function () {
    agentFilter = byId("agentFilter").value;
    if (payload) renderMessages();
  });

  poll();
  setInterval(poll, POLL_MS);
  setInterval(function () {
    if (!payload) {
      byId("clock").textContent = clock(Date.now()) + " ICT";
      return;
    }
    if (byId("clock").classList.contains("err")) return;
    byId("clock").textContent = clock(now()) + " ICT";
    renderKpis();
    renderGraph();
    renderTasks();
    renderAgents();
  }, 1000);
})();
</script>
</body>
</html>
`;
