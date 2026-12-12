// OWNER: Teammate 3 — dashboard task status.
// TODO: Teammate 3 — select a task and pin it while a negotiation is in flight.

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { previewTasks, type PreviewTask } from "../previewData";
import { Panel } from "./Panel";

const lifecycle = ["open", "negotiating", "agreed", "confirmed"] as const;

const statusClass: Record<string, string> = {
  open: "bg-stone-700 text-stone-100",
  negotiating: "bg-amber-500/20 text-amber-200",
  agreed: "bg-sky-500/20 text-sky-200",
  confirmed: "bg-emerald-500/20 text-emerald-200",
  failed: "bg-rose-500/20 text-rose-200",
};

function TaskList({ tasks, empty }: { tasks: PreviewTask[]; empty: string }) {
  return (
    <div className="space-y-4">
      <ol className="flex flex-wrap items-center gap-2 text-xs text-stone-400">
        {lifecycle.map((status, index) => (
          <li key={status} className="flex items-center gap-2">
            <span className={`rounded px-2 py-1 ${statusClass[status]}`}>{status}</span>
            {index < lifecycle.length - 1 ? <span aria-hidden>→</span> : null}
          </li>
        ))}
        <li className="text-stone-500">failed can end the task early</li>
      </ol>
      {tasks.length === 0 ? (
        <p className="text-sm text-stone-400">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex flex-wrap items-center gap-3 rounded-md border border-stone-800 px-3 py-2"
            >
              <span className={`rounded px-2 py-0.5 text-xs ${statusClass[task.status]}`}>
                {task.status}
              </span>
              <span className="text-sm text-stone-100">{task.title}</span>
              <span className="text-xs text-stone-500">
                {task.participantIds.join(", ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LiveStatusBar() {
  const tasks = useQuery(api.tasks.list);
  if (tasks === undefined) {
    return <p className="text-sm text-stone-400">Loading tasks…</p>;
  }
  return (
    <TaskList
      tasks={tasks.map((task) => ({
        id: task._id,
        title: task.title,
        request: task.request,
        initiatorId: task.initiatorId,
        participantIds: task.participantIds,
        status: task.status,
        agreement: task.agreement,
      }))}
      empty="No tasks yet."
    />
  );
}

export function StatusBar({ live }: { live: boolean }) {
  return (
    <Panel title="Tasks">
      {live ? (
        <LiveStatusBar />
      ) : (
        <TaskList tasks={previewTasks} empty="No preview tasks." />
      )}
    </Panel>
  );
}
