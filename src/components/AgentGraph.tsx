// OWNER: Teammate 3 — dashboard graph.
// TODO: Teammate 3 — click a node to filter the feed, and tune the force layout.

import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import ForceGraph2D from "react-force-graph-2d";
import { api } from "../../convex/_generated/api";
import { previewAgents, previewMessages } from "../previewData";
import { Panel } from "./Panel";

const ONLINE_MS = 30_000;

type GraphNode = {
  id: string;
  name: string;
  kind: "personal" | "business";
  online: boolean;
};

function isOnline(lastSeen: number | null | undefined): boolean {
  return typeof lastSeen === "number" && Date.now() - lastSeen < ONLINE_MS;
}

type GraphLink = {
  source: string;
  target: string;
  label: string;
  dashed?: boolean;
  kind?: "message" | "friend";
};

function linksBetween(
  agents: Array<{ agentId: string }>,
  messages: Array<{ from: string; to: string; type: string }>,
): GraphLink[] {
  const ids = new Set(agents.map((agent) => agent.agentId));
  const links = new Map<string, GraphLink>();
  for (const message of messages) {
    if (!ids.has(message.from) || !ids.has(message.to)) continue;
    links.set(`${message.from}->${message.to}`, {
      source: message.from,
      target: message.to,
      label: message.type,
      kind: "message",
    });
  }
  return [...links.values()];
}

function friendLinks(
  agents: Array<{ agentId: string }>,
  friendships: Array<{
    fromAgentId: string;
    toAgentId: string;
    status: "pending" | "accepted" | "declined";
  }>,
): GraphLink[] {
  const ids = new Set(agents.map((agent) => agent.agentId));
  const links: GraphLink[] = [];
  for (const row of friendships) {
    if (row.status === "declined") continue;
    if (!ids.has(row.fromAgentId) || !ids.has(row.toAgentId)) continue;
    links.push({
      source: row.fromAgentId,
      target: row.toAgentId,
      label: row.status === "accepted" ? "friends" : "friend request",
      dashed: row.status === "pending",
      kind: "friend",
    });
  }
  return links;
}

function GraphCanvas({
  nodes,
  links,
  caption,
}: {
  nodes: GraphNode[];
  links: GraphLink[];
  caption: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="space-y-3">
      <p className="text-xs text-stone-400">{caption}</p>
      {nodes.length === 0 ? (
        <p className="text-sm text-stone-300">
          No agents yet. Start the example agents so they register on the bridge.
        </p>
      ) : (
        <div
          ref={frame}
          className="h-[420px] w-full min-w-0 overflow-hidden rounded-md bg-stone-950"
        >
          {width > 0 ? (
            <ForceGraph2D
              graphData={{ nodes, links }}
              width={width}
              height={420}
              backgroundColor="#0c0a09"
              nodeRelSize={7}
              nodeLabel={(node) => `${String(node.name)} (${String(node.kind)})`}
              nodeColor={(node) => (node.kind === "business" ? "#34d399" : "#fbbf24")}
              linkColor={(link) => (link.kind === "friend" ? "#fbbf24" : "#78716c")}
              linkLineDash={(link) => (link.dashed ? [5, 4] : null)}
              linkDirectionalArrowLength={4}
              linkDirectionalArrowRelPos={1}
              linkLabel={(link) => String(link.label ?? "")}
              nodeCanvasObjectMode={() => "after"}
              nodeCanvasObject={(node, ctx) => {
                if (typeof node.x !== "number" || typeof node.y !== "number") return;
                const online = node.online === true;
                ctx.beginPath();
                ctx.arc(node.x + 6, node.y - 6, 2.6, 0, 2 * Math.PI);
                ctx.fillStyle = online ? "#34d399" : "#57534e";
                ctx.fill();
              }}
              cooldownTicks={80}
            />
          ) : null}
        </div>
      )}
      <ul className="flex min-w-0 flex-wrap gap-2 text-xs">
        {nodes.map((node) => (
          <li
            key={node.id}
            className="inline-flex items-center gap-1.5 rounded-full border border-stone-700 px-2 py-1 text-stone-200"
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${node.online ? "bg-emerald-400" : "bg-stone-600"}`}
              title={node.online ? "Seen in the last 30 seconds" : "Offline"}
            />
            <span
              className={
                node.kind === "business" ? "text-emerald-300" : "text-amber-300"
              }
            >
              {node.kind}
            </span>{" "}
            {node.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LiveAgentGraph() {
  const agents = useQuery(api.agents.list);
  const messages = useQuery(api.messages.listRecent, { limit: 50 });
  const friendships = useQuery(api.friends.list);

  if (agents === undefined || messages === undefined || friendships === undefined) {
    return <p className="text-sm text-stone-400">Loading agents…</p>;
  }

  const nodes: GraphNode[] = agents.map((agent) => ({
    id: agent.agentId,
    name: agent.name,
    kind: agent.kind,
    online: isOnline(agent.lastSeen),
  }));

  return (
    <GraphCanvas
      nodes={nodes}
      links={[...linksBetween(agents, messages), ...friendLinks(agents, friendships)]}
      caption="Live agents. Gray edges are messages. Amber edges are friendships: solid is accepted, dashed is pending. A green dot means lastSeen within 30 seconds."
    />
  );
}

export function AgentGraph({ live }: { live: boolean }) {
  return (
    <Panel title="Agent network">
      {live ? (
        <LiveAgentGraph />
      ) : (
        <GraphCanvas
          nodes={previewAgents.map((agent) => ({
            id: agent.agentId,
            name: agent.name,
            kind: agent.kind,
            online: false,
          }))}
          links={[
            ...linksBetween(previewAgents, previewMessages),
            {
              source: "sim-noon-assistant",
              target: "sim-riverside-bistro",
              label: "friends",
              kind: "friend",
            },
            {
              source: "sim-noon-assistant",
              target: "sim-lantern-noodle",
              label: "friend request",
              dashed: true,
              kind: "friend",
            },
          ]}
          caption="Simulated preview — Convex is not connected. Amber solid is an accepted friendship. Amber dashed is a pending request. Links are not a negotiation result."
        />
      )}
    </Panel>
  );
}
