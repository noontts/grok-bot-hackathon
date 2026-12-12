// OWNER: Teammate 3 — dashboard graph.
// TODO: Teammate 3 — click a node to filter the feed, and tune the force layout.

import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import ForceGraph2D from "react-force-graph-2d";
import { api } from "../../convex/_generated/api";
import { previewAgents, previewMessages } from "../previewData";
import { Panel } from "./Panel";

type GraphNode = {
  id: string;
  name: string;
  kind: "personal" | "business";
};

type GraphLink = {
  source: string;
  target: string;
  label: string;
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
    });
  }
  return [...links.values()];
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
          No agents yet. Run <code className="text-amber-200">npx convex run seed:seed</code>.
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
              linkColor={() => "#78716c"}
              linkDirectionalArrowLength={4}
              linkDirectionalArrowRelPos={1}
              linkLabel={(link) => String(link.label ?? "")}
              cooldownTicks={80}
            />
          ) : null}
        </div>
      )}
      <ul className="flex min-w-0 flex-wrap gap-2 text-xs">
        {nodes.map((node) => (
          <li
            key={node.id}
            className="rounded-full border border-stone-700 px-2 py-1 text-stone-200"
          >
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

  if (agents === undefined || messages === undefined) {
    return <p className="text-sm text-stone-400">Loading agents…</p>;
  }

  const nodes: GraphNode[] = agents.map((agent) => ({
    id: agent.agentId,
    name: agent.name,
    kind: agent.kind,
  }));

  return (
    <GraphCanvas
      nodes={nodes}
      links={linksBetween(agents, messages)}
      caption="Live agents. Edges are negotiation messages. Demo agents are labeled SIMULATED."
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
          }))}
          links={linksBetween(previewAgents, previewMessages)}
          caption="Simulated preview — Convex is not connected. Links are not a negotiation result."
        />
      )}
    </Panel>
  );
}
