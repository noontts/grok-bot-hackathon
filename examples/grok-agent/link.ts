export class LinkError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "LinkError";
    this.status = status;
  }
}

export type LinkClient = {
  url: string;
  token?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export async function linkFetch(
  client: LinkClient,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; auth?: boolean },
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.auth !== false) {
    if (!client.token) throw new LinkError("Missing agent token", 401);
    headers.Authorization = `Bearer ${client.token}`;
  }
  const response = await fetch(`${client.url}${path}`, {
    method: init.method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text };
    }
  }
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === "string"
        ? payload.error
        : response.statusText || "Request failed";
    throw new LinkError(message, response.status);
  }
  return payload;
}

export type InboxMessage = {
  messageId: string;
  taskId: string;
  from: string;
  to: string;
  type: string;
  body: string;
  summary: string | null;
  createdAt: number;
  taskStatus: string | null;
};

export type InboxFriendRequest = {
  from: string;
  fromName: string;
  createdAt: number;
};

export type Inbox = {
  messages: InboxMessage[];
  friendRequests: InboxFriendRequest[];
};

export async function fetchInbox(client: LinkClient, since: number): Promise<Inbox> {
  const payload = await linkFetch(client, `/inbox?since=${encodeURIComponent(String(since))}`, {
    method: "GET",
  });
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    throw new LinkError("Inbox response was not { messages: [] }", 502);
  }
  return {
    messages: payload.messages.filter(isInboxMessage),
    friendRequests: readFriendRequests(payload.friendRequests),
  };
}

function readFriendRequests(value: unknown): InboxFriendRequest[] {
  if (!Array.isArray(value)) return [];
  const requests: InboxFriendRequest[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.from !== "string" || item.from.trim() === "") continue;
    const from = item.from.trim();
    const fromName =
      typeof item.fromName === "string" && item.fromName.trim() !== "" ? item.fromName.trim() : from;
    requests.push({
      from,
      fromName,
      createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
    });
  }
  return requests;
}

function isInboxMessage(value: unknown): value is InboxMessage {
  if (!isRecord(value)) return false;
  return (
    typeof value.messageId === "string" &&
    typeof value.taskId === "string" &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    typeof value.type === "string" &&
    typeof value.body === "string" &&
    typeof value.createdAt === "number"
  );
}

export type TaskView = {
  task: {
    taskId: string;
    title: string;
    request: string;
    status: string;
    initiatorId: string;
    participantIds: string[];
    agreement: unknown;
    confirmations: Array<{ agentId: string; at: number }>;
  };
  thread: Array<{
    type: string;
    from: string;
    to: string;
    body: string;
  }>;
};

export async function fetchTask(client: LinkClient, taskId: string): Promise<TaskView> {
  const payload = await linkFetch(client, `/tasks/${encodeURIComponent(taskId)}`, {
    method: "GET",
    auth: false,
  });
  if (!isRecord(payload) || !isRecord(payload.task) || !Array.isArray(payload.thread)) {
    throw new LinkError("Task response was missing task or thread", 502);
  }
  const task = payload.task;
  if (typeof task.status !== "string" || typeof task.title !== "string" || typeof task.request !== "string") {
    throw new LinkError("Task response was incomplete", 502);
  }
  const thread = payload.thread.filter(isThreadMessage);
  return {
    task: {
      taskId,
      title: task.title,
      request: task.request,
      status: task.status,
      initiatorId: typeof task.initiatorId === "string" ? task.initiatorId : "",
      participantIds: Array.isArray(task.participantIds)
        ? task.participantIds.filter((item): item is string => typeof item === "string")
        : [],
      agreement: task.agreement ?? null,
      confirmations: Array.isArray(task.confirmations)
        ? task.confirmations.filter(isConfirmation)
        : [],
    },
    thread,
  };
}

function isConfirmation(value: unknown): value is { agentId: string; at: number } {
  if (!isRecord(value)) return false;
  return typeof value.agentId === "string" && typeof value.at === "number";
}

function isThreadMessage(value: unknown): value is TaskView["thread"][number] {
  if (!isRecord(value)) return false;
  return (
    typeof value.type === "string" &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    typeof value.body === "string"
  );
}
