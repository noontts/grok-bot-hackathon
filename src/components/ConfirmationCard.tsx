// OWNER: Teammate 3 — dashboard confirmation.
// TODO: Teammate 3 — render agreement fields (time, party, price) once the shape settles.

import { useQuery } from "convex/react";
import { motion } from "framer-motion";
import { api } from "../../convex/_generated/api";
import { Panel } from "./Panel";

type CardTask = {
  id: string;
  title: string;
  status: "agreed" | "confirmed";
  agreement?: unknown;
  progress: string;
};

function confirmationProgress(
  initiatorId: string,
  participantIds: string[],
  confirmations: Array<{ agentId: string }> | undefined,
  names: Map<string, string>,
): string {
  const seen = new Set<string>();
  const required: string[] = [];
  for (const id of [initiatorId, ...participantIds]) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    required.push(id);
  }
  const confirmed = new Set((confirmations ?? []).map((item) => item.agentId));
  if (required.length === 0) return "Waiting for participants";
  return required
    .map((id) => {
      const name = names.get(id) ?? id;
      return confirmed.has(id) ? `${name} ✓` : `${name} waiting`;
    })
    .join(" · ");
}

function CardBody({ task }: { task: CardTask | null }) {
  return (
    <motion.div
      key={task?.id ?? "waiting"}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35 }}
      className="rounded-md border border-stone-800 bg-stone-950/80 p-4"
    >
      {task === null ? (
        <>
          <p className="text-sm font-medium text-stone-100">No confirmation yet</p>
          <p className="mt-1 text-sm text-stone-400">
            When an external agent accepts or confirms, the agreement JSON shows up here. Nothing is filled in ahead of time.
          </p>
        </>
      ) : (
        <>
          <p className="text-xs uppercase tracking-wide text-emerald-300">
            {task.status === "confirmed" ? "Confirmed" : "Agreed — waiting for confirm"}
          </p>
          <p className="mt-1 text-lg text-stone-50">{task.title}</p>
          <p className="mt-2 text-sm text-stone-200">{task.progress}</p>
          {task.agreement === undefined ? (
            <p className="mt-3 text-sm text-stone-400">No agreement object on this task.</p>
          ) : (
            <pre className="mt-3 overflow-auto rounded bg-stone-900 p-3 text-xs text-emerald-100">
              {JSON.stringify(task.agreement, null, 2)}
            </pre>
          )}
        </>
      )}
    </motion.div>
  );
}

function LiveConfirmationCard() {
  const tasks = useQuery(api.tasks.list);
  const agents = useQuery(api.agents.list);
  if (tasks === undefined || agents === undefined) {
    return <p className="text-sm text-stone-400">Loading confirmation…</p>;
  }
  const featured =
    tasks.find((task) => task.status === "confirmed") ??
    tasks.find((task) => task.status === "agreed");
  const names = new Map(agents.map((agent) => [agent.agentId, agent.name]));
  return (
    <CardBody
      task={
        featured
          ? {
              id: featured._id,
              title: featured.title,
              status: featured.status as "agreed" | "confirmed",
              agreement: featured.agreement,
              progress: confirmationProgress(
                featured.initiatorId,
                featured.participantIds,
                featured.confirmations,
                names,
              ),
            }
          : null
      }
    />
  );
}

export function ConfirmationCard({ live }: { live: boolean }) {
  return (
    <Panel title="Confirmation">
      {live ? (
        <LiveConfirmationCard />
      ) : (
        <CardBody
          task={{
            id: "preview-confirm",
            title: "Dinner tonight",
            status: "agreed",
            agreement: { venue: "Riverside Bistro", time: "20:30", partySize: 2 },
            progress: "SIMULATED — Noon's assistant ✓ · SIMULATED — Riverside Bistro waiting",
          }}
        />
      )}
    </Panel>
  );
}
