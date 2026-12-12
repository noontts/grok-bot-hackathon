// OWNER: Teammate 3 — dashboard message feed.
// TODO: Teammate 3 — filter by task and show the thread in order beside the graph.

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { previewMessages } from "../previewData";
import { Panel } from "./Panel";

type FeedMessage = {
  id: string;
  from: string;
  to: string;
  type: string;
  body: string;
  summary?: string;
  flag?: string;
  createdAt: number;
};

const BROKER_ID = "agentlink-broker";

const typeClass: Record<string, string> = {
  discover: "bg-sky-500/15 text-sky-200",
  query: "bg-violet-500/15 text-violet-200",
  propose: "bg-amber-500/15 text-amber-200",
  counter: "bg-orange-500/15 text-orange-200",
  accept: "bg-emerald-500/15 text-emerald-200",
  reject: "bg-rose-500/15 text-rose-200",
  inform: "bg-stone-500/20 text-stone-200",
  confirm: "bg-emerald-400/20 text-emerald-100",
};

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("en-GB", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function FeedList({
  messages,
  empty,
}: {
  messages: FeedMessage[];
  empty: string;
}) {
  if (messages.length === 0) {
    return <p className="text-sm text-stone-400">{empty}</p>;
  }

  return (
    <ol className="max-h-[420px] min-w-0 space-y-3 overflow-auto pr-1">
      {messages.map((message) => {
        const broker = message.from === BROKER_ID;
        return (
          <li
            key={message.id}
            className={`min-w-0 rounded-md border p-3 ${
              broker
                ? "border-amber-600/80 bg-amber-950/40"
                : "border-stone-800 bg-stone-950/70"
            }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              <span
                className={`rounded px-1.5 py-0.5 font-medium ${typeClass[message.type] ?? "bg-stone-800 text-stone-200"}`}
              >
                {message.type}
              </span>
              {broker ? (
                <span className="rounded bg-amber-400/20 px-1.5 py-0.5 font-medium text-amber-100">
                  broker
                </span>
              ) : null}
              <span className="min-w-0 break-all text-stone-400">
                {message.from} → {message.to}
              </span>
              <span className="ml-auto text-stone-500">{formatTime(message.createdAt)}</span>
            </div>
            {message.summary ? (
              <p className="mt-2 break-words text-sm text-stone-100">{message.summary}</p>
            ) : null}
            <p className="mt-1 break-words text-sm text-stone-300">{message.body}</p>
            {message.flag ? (
              <p className="mt-2 text-xs text-rose-300">Flagged: {message.flag}</p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function LiveMessageFeed() {
  const messages = useQuery(api.messages.listRecent, { limit: 50 });
  if (messages === undefined) {
    return <p className="text-sm text-stone-400">Loading messages…</p>;
  }
  return (
    <FeedList
      messages={messages.map((message) => ({
        id: message._id,
        from: message.from,
        to: message.to,
        type: message.type,
        body: message.body,
        summary: message.summary,
        flag: message.flag,
        createdAt: message._creationTime,
      }))}
      empty="No messages yet. External agents show up here after they send through the bridge."
    />
  );
}

export function MessageFeed({ live }: { live: boolean }) {
  return (
    <Panel title="Messages">
      {live ? (
        <LiveMessageFeed />
      ) : (
        <FeedList
          messages={previewMessages}
          empty="No preview messages."
        />
      )}
    </Panel>
  );
}
