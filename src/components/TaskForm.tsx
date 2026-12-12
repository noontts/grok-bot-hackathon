// OWNER: Teammate 3 — dashboard task form.
// TODO: Teammate 3 — show matched agent names, not only the count.

import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { api } from "../../convex/_generated/api";
import { Panel } from "./Panel";

const fieldClass =
  "w-full rounded-md border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 outline-none focus:border-amber-400";

function Fields({
  disabled,
  note,
  pending,
  error,
  result,
  personalIds,
  onSubmit,
}: {
  disabled: boolean;
  note?: string;
  pending?: boolean;
  error?: string | null;
  result?: { taskId: string; matched: number } | null;
  personalIds: string[];
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="grid gap-3 md:grid-cols-2" onSubmit={onSubmit}>
      <label className="block text-sm text-stone-300">
        Initiator
        <input
          name="initiatorId"
          list="personal-agents"
          defaultValue="sim-noon-assistant"
          disabled={disabled}
          className={`${fieldClass} mt-1`}
        />
        <datalist id="personal-agents">
          {personalIds.map((agentId) => (
            <option key={agentId} value={agentId} />
          ))}
        </datalist>
      </label>
      <label className="block text-sm text-stone-300">
        Capability
        <input
          name="capability"
          defaultValue="reservations"
          disabled={disabled}
          className={`${fieldClass} mt-1`}
        />
      </label>
      <label className="block text-sm text-stone-300 md:col-span-2">
        Title
        <input
          name="title"
          defaultValue="Dinner tonight"
          disabled={disabled}
          className={`${fieldClass} mt-1`}
        />
      </label>
      <label className="block text-sm text-stone-300 md:col-span-2">
        Request
        <textarea
          name="request"
          rows={3}
          defaultValue="Table for 2 tonight (2026-12-12) around 19:00. Thai food. Budget 800 THB for the party."
          disabled={disabled}
          className={`${fieldClass} mt-1`}
        />
      </label>
      <div className="md:col-span-2 flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={disabled || pending}
          className="rounded-md bg-amber-400 px-3 py-2 text-sm font-semibold text-stone-950 disabled:cursor-not-allowed disabled:bg-stone-700 disabled:text-stone-400"
        >
          {pending ? "Opening…" : "Open task"}
        </button>
        {note ? <p className="text-sm text-stone-400">{note}</p> : null}
        {error ? <p className="text-sm text-rose-300">{error}</p> : null}
        {result ? (
          <p className="text-sm text-emerald-300">
            Task {result.taskId} · {result.matched} business agent
            {result.matched === 1 ? "" : "s"}
          </p>
        ) : null}
      </div>
    </form>
  );
}

function LiveTaskForm() {
  const agents = useQuery(api.agents.list);
  const openTask = useMutation(api.tasks.open);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ taskId: string; matched: number } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const initiatorId = String(form.get("initiatorId") ?? "").trim();
    const title = String(form.get("title") ?? "").trim();
    const request = String(form.get("request") ?? "").trim();
    const capability = String(form.get("capability") ?? "").trim();
    setPending(true);
    setError(null);
    try {
      const opened = await openTask({
        initiatorId,
        title,
        request,
        ...(capability ? { capability } : {}),
      });
      setResult({ taskId: opened.taskId, matched: opened.matched });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not open the task");
    } finally {
      setPending(false);
    }
  }

  const personalIds = (agents ?? [])
    .filter((agent) => agent.kind === "personal")
    .map((agent) => agent.agentId);

  return (
    <Fields
      disabled={false}
      pending={pending}
      error={error}
      result={result}
      personalIds={personalIds}
      onSubmit={(event) => {
        void onSubmit(event);
      }}
    />
  );
}

export function TaskForm({ live }: { live: boolean }) {
  return (
    <Panel title="Open a task" aside={<span className="text-xs text-stone-500">discover</span>}>
      {live ? (
        <LiveTaskForm />
      ) : (
        <Fields
          disabled
          personalIds={["sim-noon-assistant"]}
          note="Set VITE_CONVEX_URL to open a task. This inserts discover messages. Agents reply from outside the bridge."
        />
      )}
    </Panel>
  );
}
