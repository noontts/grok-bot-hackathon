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
};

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
  if (tasks === undefined) {
    return <p className="text-sm text-stone-400">Loading confirmation…</p>;
  }
  const featured =
    tasks.find((task) => task.status === "confirmed") ??
    tasks.find((task) => task.status === "agreed");
  return (
    <CardBody
      task={
        featured
          ? {
              id: featured._id,
              title: featured.title,
              status: featured.status as "agreed" | "confirmed",
              agreement: featured.agreement,
            }
          : null
      }
    />
  );
}

export function ConfirmationCard({ live }: { live: boolean }) {
  return (
    <Panel title="Confirmation">
      {live ? <LiveConfirmationCard /> : <CardBody task={null} />}
    </Panel>
  );
}
