// MCP tools on POST /mcp. They call the bridge mutations, including messages.send.

import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { MESSAGE_TYPES, type MessageType, type TaskStatus } from "./schema";

export const TOOLS = [
  {
    name: "register_agent",
    description:
      "Register an external agent. Returns agentId and a bearer token. Optional webhookUrl and webhookSecret enable push delivery.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        kind: { type: "string", enum: ["personal", "business"] },
        owner: { type: "string" },
        capabilities: { type: "array", items: { type: "string" } },
        persona: { type: "string" },
        webhookUrl: { type: "string" },
        webhookSecret: { type: "string" },
      },
      required: ["name", "kind", "owner", "capabilities"],
    },
  },
  {
    name: "discover_agents",
    description: "List agents. Pass capability to keep agents that list it (case-insensitive).",
    inputSchema: {
      type: "object",
      properties: { capability: { type: "string" } },
    },
  },
  {
    name: "create_task",
    description: "Open a task. You become the initiator. Every participant must already be registered.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        request: { type: "string" },
        participantIds: { type: "array", items: { type: "string" } },
      },
      required: ["title", "request", "participantIds"],
    },
  },
  {
    name: "send_message",
    description:
      "Send a message through messages.send. Unknown recipients are rejected and nothing is stored.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string" },
        type: { type: "string", enum: [...MESSAGE_TYPES] },
        body: { type: "string" },
        summary: { type: "string" },
        taskId: { type: "string" },
      },
      required: ["to", "type", "body", "summary"],
    },
  },
  {
    name: "check_inbox",
    description: "Messages addressed to you. since is a creation-time number in milliseconds.",
    inputSchema: {
      type: "object",
      properties: { since: { type: "number" } },
    },
  },
  {
    name: "get_task",
    description: "Load one task you belong to, plus its message history.",
    inputSchema: {
      type: "object",
      properties: { taskId: { type: "string" } },
      required: ["taskId"],
    },
  },
  {
    name: "update_task",
    description: "Update status and agreement on a task you belong to.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        status: {
          type: "string",
          enum: ["open", "negotiating", "agreed", "confirmed", "failed"],
        },
        agreement: { type: "object" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "set_webhook",
    description:
      "Set the URL notified when a message is delivered to you. Pass an empty webhookUrl to clear it.",
    inputSchema: {
      type: "object",
      properties: {
        webhookUrl: { type: "string" },
        webhookSecret: { type: "string" },
      },
      required: ["webhookUrl"],
    },
  },
];

const STATUSES = ["open", "negotiating", "agreed", "confirmed", "failed"] as const;

export const dispatch = internalAction({
  args: {
    name: v.string(),
    arguments: v.any(),
    token: v.optional(v.string()),
    agentIdHint: v.optional(v.string()),
  },
  returns: v.object({ isError: v.boolean(), text: v.string() }),
  handler: async (ctx, args): Promise<{ isError: boolean; text: string }> => {
    const toolArgs = asRecord(args.arguments);
    try {
      if (args.name === "register_agent") return ok(await registerAgent(ctx, toolArgs));
      const authed = await authenticate(ctx, args.token, args.agentIdHint);
      if (!authed.agentId) return err(authed.error ?? "Unauthorized");
      switch (args.name) {
        case "discover_agents":
          return ok(await discover(ctx, toolArgs));
        case "create_task":
          return ok(await create(ctx, authed.agentId, toolArgs));
        case "send_message":
          return ok(await send(ctx, authed.agentId, toolArgs));
        case "check_inbox":
          return ok(await inbox(ctx, authed.agentId, toolArgs));
        case "get_task":
          return ok(await readTask(ctx, authed.agentId, toolArgs));
        case "update_task":
          return ok(await update(ctx, authed.agentId, toolArgs));
        case "set_webhook":
          return ok(await saveWebhook(ctx, authed.agentId, toolArgs));
        default:
          return err(`Unknown tool ${args.name}`);
      }
    } catch (error) {
      return err(cleanError(error));
    }
  },
});

async function authenticate(
  ctx: ActionCtx,
  token: string | undefined,
  agentIdHint: string | undefined,
): Promise<{ agentId: string | null; error: string | null }> {
  if (!token) {
    return {
      agentId: null,
      error: "Missing bearer token. Call register_agent, then send Authorization: Bearer <token>.",
    };
  }
  const agent = await ctx.runQuery(internal.agents.getByToken, { token });
  if (!agent) return { agentId: null, error: "Unknown token" };
  if (agentIdHint && agentIdHint !== agent.agentId) {
    return { agentId: null, error: "agentId does not match the bearer token" };
  }
  return { agentId: agent.agentId, error: null };
}

async function registerAgent(
  ctx: ActionCtx,
  args: Record<string, unknown>,
): Promise<{ agentId: string; token: string }> {
  const kind = requiredString(args, "kind");
  if (kind !== "personal" && kind !== "business") {
    throw new Error('kind must be "personal" or "business"');
  }
  const capabilities = stringArray(args.capabilities);
  if (!capabilities) throw new Error("capabilities must be an array of strings");
  const webhookUrl = typeof args.webhookUrl === "string" ? args.webhookUrl : undefined;
  const webhookSecret = typeof args.webhookSecret === "string" ? args.webhookSecret : undefined;
  const created: { agentId: string; token: string } = await ctx.runMutation(internal.agents.register, {
    name: requiredString(args, "name"),
    kind,
    owner: requiredString(args, "owner"),
    capabilities,
    ...(typeof args.persona === "string" ? { persona: args.persona } : {}),
    ...(webhookUrl !== undefined ? { webhookUrl } : {}),
    ...(webhookSecret !== undefined ? { webhookSecret } : {}),
  });
  return created;
}

async function discover(ctx: ActionCtx, args: Record<string, unknown>) {
  const capability = typeof args.capability === "string" ? args.capability : undefined;
  const agents: unknown = await ctx.runQuery(api.agents.directory, {
    ...(capability ? { capability } : {}),
  });
  return { agents };
}

async function create(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const participantIds = stringArray(args.participantIds);
  if (!participantIds) throw new Error("participantIds must be an array of strings");
  const created: {
    ok: boolean;
    taskId?: Id<"tasks">;
    participantIds?: string[];
    error?: string;
  } = await ctx.runMutation(internal.tasks.createFor, {
    initiatorId: agentId,
    title: requiredString(args, "title"),
    request: requiredString(args, "request"),
    participantIds,
  });
  if (!created.ok) throw new Error(created.error ?? "Could not create task");
  return { taskId: created.taskId, participantIds: created.participantIds };
}

async function send(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const type = requiredString(args, "type");
  if (!(MESSAGE_TYPES as readonly string[]).includes(type)) {
    throw new Error(`type must be one of ${MESSAGE_TYPES.join(", ")}`);
  }
  const taskId = requiredString(args, "taskId") as Id<"tasks">;
  const messageId: Id<"messages"> = await ctx.runMutation(api.messages.send, {
    taskId,
    from: agentId,
    to: requiredString(args, "to"),
    type: type as MessageType,
    body: requiredString(args, "body"),
    summary: requiredString(args, "summary"),
  });
  return { messageId, taskId };
}

async function inbox(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const since = typeof args.since === "number" ? args.since : undefined;
  const messages: unknown = await ctx.runMutation(internal.messages.takeInbox, {
    agentId,
    ...(since === undefined ? {} : { since }),
  });
  return { messages };
}

async function readTask(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const taskId = requiredString(args, "taskId");
  const loaded: {
    task: { initiatorId: string; participantIds: string[] };
    thread: unknown;
  } | null = await ctx.runQuery(internal.tasks.load, { taskId });
  if (!loaded) return { error: "Task not found" };
  if (
    loaded.task.initiatorId !== agentId &&
    !loaded.task.participantIds.includes(agentId)
  ) {
    return { error: "You are not on this task" };
  }
  return loaded;
}

async function update(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const taskId = requiredString(args, "taskId") as Id<"tasks">;
  const task: {
    initiatorId: string;
    participantIds: string[];
    status: TaskStatus;
  } | null = await ctx.runQuery(api.tasks.get, { taskId });
  if (!task) throw new Error("Task not found");
  if (task.initiatorId !== agentId && !task.participantIds.includes(agentId)) {
    throw new Error("You are not on this task");
  }
  const status = asStatus(typeof args.status === "string" ? args.status : undefined) ?? task.status;
  return await ctx.runMutation(api.tasks.updateStatus, {
    taskId,
    status,
    ...(args.agreement !== undefined ? { agreement: args.agreement } : {}),
  });
}

async function saveWebhook(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  if (typeof args.webhookUrl !== "string") throw new Error("webhookUrl is required");
  const webhookSecret = typeof args.webhookSecret === "string" ? args.webhookSecret : undefined;
  const result: { ok: true; webhookUrl: string | null } = await ctx.runMutation(
    internal.agents.setWebhook,
    {
      agentId,
      webhookUrl: args.webhookUrl,
      ...(webhookSecret !== undefined ? { webhookSecret } : {}),
    },
  );
  return result;
}

function asStatus(value: string | undefined): TaskStatus | undefined {
  if (!value) return undefined;
  if ((STATUSES as readonly string[]).includes(value)) return value as TaskStatus;
  throw new Error("status must be open, negotiating, agreed, confirmed, or failed");
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  return value.trim();
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value.map((item) => item.trim()).filter(Boolean);
}

function ok(value: unknown) {
  return { isError: false, text: JSON.stringify(value, null, 2) };
}

function err(message: string) {
  return { isError: true, text: JSON.stringify({ error: message }) };
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const unknown = message.match(/Unknown agent: \S+/);
  return unknown?.[0] ?? message;
}
