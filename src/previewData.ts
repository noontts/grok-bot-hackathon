// UI fixtures for when VITE_CONVEX_URL is unset.
// These are layout samples, not negotiation outcomes.

export type PreviewAgent = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
};

export type PreviewTask = {
  id: string;
  title: string;
  request: string;
  initiatorId: string;
  participantIds: string[];
  status: "open" | "negotiating" | "agreed" | "confirmed" | "failed";
  agreement?: unknown;
};

export type PreviewMessage = {
  id: string;
  taskId: string;
  from: string;
  to: string;
  type: string;
  body: string;
  summary?: string;
  createdAt: number;
};

export const previewAgents: PreviewAgent[] = [
  {
    agentId: "sim-noon-assistant",
    name: "SIMULATED — Noon's assistant",
    kind: "personal",
  },
  {
    agentId: "sim-riverside-bistro",
    name: "SIMULATED — Riverside Bistro",
    kind: "business",
  },
  {
    agentId: "sim-lantern-noodle",
    name: "SIMULATED — Lantern Noodle Bar",
    kind: "business",
  },
];

export const previewTasks: PreviewTask[] = [
  {
    id: "preview-task",
    title: "Dinner tonight",
    request: "Table for 2 tonight around 19:00. Preview only.",
    initiatorId: "sim-noon-assistant",
    participantIds: ["sim-noon-assistant", "sim-riverside-bistro"],
    status: "open",
  },
];

export const previewMessages: PreviewMessage[] = [
  {
    id: "preview-message",
    taskId: "preview-task",
    from: "sim-noon-assistant",
    to: "sim-riverside-bistro",
    type: "discover",
    body: "UI preview. This discover message was not sent by Grok.",
    summary: "Preview only",
    createdAt: Date.UTC(2026, 11, 12, 12, 0),
  },
];
