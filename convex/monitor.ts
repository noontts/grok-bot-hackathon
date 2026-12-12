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
:root { color-scheme: dark; --bg:#0b0e13; --line:#243041; --text:#d7dde6; --muted:#8b98a8; --green:#3dd68c; --amber:#e6b450; --red:#f07178; }
* { box-sizing: border-box; }
html, body { margin:0; background:var(--bg); color:var(--text); font:12px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
body { padding:10px 12px 28px; }
header { display:flex; gap:16px; align-items:baseline; justify-content:space-between; border-bottom:1px solid var(--line); padding-bottom:8px; }
.brand { font-weight:700; letter-spacing:.14em; }
.brand span { color:var(--green); }
#stats, #clock { color:var(--muted); white-space:nowrap; }
h2 { margin:14px 0 4px; font-size:11px; letter-spacing:.12em; text-transform:uppercase; color:var(--muted); font-weight:600; }
.legend, .counts { margin:0 0 6px; color:var(--muted); }
.filters { display:flex; gap:12px; align-items:center; margin:0 0 6px; color:var(--muted); }
select { background:#10151c; color:var(--text); border:1px solid var(--line); font:inherit; padding:2px 4px; max-width:280px; }
.wrap { overflow-x:auto; border:1px solid var(--line); }
table { width:100%; border-collapse:collapse; }
th { text-align:left; color:var(--muted); font-weight:600; font-size:10px; letter-spacing:.06em; text-transform:uppercase; padding:3px 6px; border-bottom:1px solid var(--line); white-space:nowrap; }
td { padding:3px 6px; border-bottom:1px solid #1a2230; white-space:nowrap; vertical-align:top; }
td.clip { max-width:280px; overflow:hidden; text-overflow:ellipsis; }
td.num { text-align:right; font-variant-numeric:tabular-nums; }
tr.stuck td { background:rgba(230,180,80,.12); }
tr.bad td { background:rgba(240,113,120,.12); }
.dot { display:inline-block; width:7px; height:7px; border-radius:50%; background:#3a4450; margin-right:5px; vertical-align:0; }
.dot.on { background:var(--green); box-shadow:0 0 5px var(--green); }
.muted { color:var(--muted); }
.warn { color:var(--amber); }
.err { color:var(--red); }
#clock.err { color:var(--red); }
</style>
</head>
<body>
<header>
  <div class="brand">AGENTLINK <span>OPS</span></div>
  <div id="stats">waiting</div>
  <div id="clock">—</div>
</header>
<section>
  <h2>Agents</h2>
  <p class="legend"><span class="dot on"></span>seen in 30s <span class="dot"></span>idle · hook is yes/no, URL stays on the server</p>
  <div class="wrap"><table>
    <thead><tr>
      <th>name</th><th>agentId</th><th>kind</th><th>public</th><th>capabilities</th>
      <th>connection</th><th>hook</th><th>seen</th><th>in</th><th>fr</th>
    </tr></thead>
    <tbody id="agentRows"><tr><td class="muted" colspan="10">loading</td></tr></tbody>
  </table></div>
</section>
<section>
  <h2>Tasks</h2>
  <p class="counts" id="taskCounts">—</p>
  <p class="legend">STUCK: negotiating or agreed, no activity for 5 minutes.</p>
  <div class="wrap"><table>
    <thead><tr>
      <th>title</th><th>status</th><th>participants</th><th>msgs</th><th>conf</th><th>age</th><th>last</th>
    </tr></thead>
    <tbody id="taskRows"><tr><td class="muted" colspan="7">loading</td></tr></tbody>
  </table></div>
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
  var payload = null;
  var baseNow = 0;
  var baseAt = 0;
  var taskFilter = "";
  var agentFilter = "";
  var polling = false;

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

  function renderTasks() {
    var body = byId("taskRows");
    clear(body);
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
      emptyRow(body, 7, "no tasks");
      return;
    }
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      var flag = task.status === "failed" ? "FAILED" : task.stuck ? "STUCK" : "";
      var title = td(task.title, "clip");
      title.title = task.title || "";
      var who = td((task.participants || []).join(", "), "clip");
      who.title = (task.participants || []).join(", ");
      var statusCell = td(flag ? task.status + "  " + flag : task.status);
      var rowClass = task.status === "failed" ? "bad" : task.stuck ? "stuck" : "";
      addRow(body, rowClass, [
        title,
        statusCell,
        who,
        td(String(task.messageCount), "num"),
        td(String(task.confirmations) + "/" + String(task.confirmRequired), "num"),
        td(age(now() - task.createdAt)),
        td(age(now() - task.lastActivity))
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
      addRow(body, "", [
        td(clock(row.at)),
        td(row.type),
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
    var counts = payload.counts || {};
    byId("stats").textContent = [
      (counts.agents || 0) + " agents",
      (counts.tasks || 0) + " tasks",
      (counts.messages || 0) + " msgs",
      (counts.undelivered || 0) + " undelivered",
      (counts.eventsLastHour || 0) + " events/h"
    ].join("   ");
    byId("clock").textContent = clock(now()) + " ICT";
    renderAgents();
    renderTasks();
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
    renderAgents();
    renderTasks();
  }, 1000);
})();
</script>
</body>
</html>
`;
