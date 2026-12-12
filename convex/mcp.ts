// MCP tools for external agents. Transport is POST /mcp in convex/http.ts.
// In-house agents do not use this module. Their turns stay in brain.ts.

import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { MESSAGE_TYPES, type MessageType, type TaskStatus } from "./schema";
import { parseHttpUrl, randomToken, sha256Hex } from "./token";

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
    description: "Open a task. You become the initiator.",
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
      "Send a message through messages.send. Fails with Unknown agent if `to` is not registered, and stores nothing.",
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
    description:
      "Messages addressed to you, oldest first, with the task request. `since` is a creation-time number.",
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
      "Set the URL notified when a message is delivered to you. Pass an empty webhookUrl to clear it. Without a webhook, poll check_inbox.",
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

const TASK_STATUSES = ["open", "negotiating", "agreed", "confirmed", "failed"] as const;

export const agentByTokenHash = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    if (!agent) return null;
    return { agentId: agent.agentId, external: agent.external === true };
  },
});

export const registerExternal = internalMutation({
  args: {
    name: v.string(),
    kind: v.union(v.literal("personal"), v.literal("business")),
    owner: v.string(),
    capabilities: v.array(v.string()),
    persona: v.string(),
    tokenHash: v.string(),
    webhookUrl: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let agentId = slugify(args.name);
    const taken = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", agentId))
      .unique();
    if (taken) agentId = `${agentId}-${args.tokenHash.slice(0, 6)}`;
    const webhook = webhookFields(args);
    await ctx.db.insert("agents", {
      agentId,
      name: args.name,
      kind: args.kind,
      owner: args.owner,
      capabilities: args.capabilities,
      persona: args.persona,
      data: {},
      external: true,
      tokenHash: args.tokenHash,
      ...webhook,
    });
    return { agentId };
  },
});

export const setWebhook = internalMutation({
  args: {
    agentId: v.string(),
    webhookUrl: v.string(),
    webhookSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
    if (!agent) throw new Error("Agent not found");
    if (agent.external !== true) throw new Error("Only external agents can set a webhook");
    if (!args.webhookUrl.trim()) {
      await ctx.db.patch(agent._id, { webhookUrl: "", webhookSecret: "" });
      return { ok: true as const, webhookUrl: null };
    }
    const fields = webhookFields(args);
    await ctx.db.patch(agent._id, fields);
    return { ok: true as const, webhookUrl: fields.webhookUrl ?? null };
  },
});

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
  const agent = await ctx.runQuery(internal.mcp.agentByTokenHash, {
    tokenHash: await sha256Hex(token),
  });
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
  const name = requiredString(args, "name");
  const owner = requiredString(args, "owner");
  const kind = requiredString(args, "kind");
  if (kind !== "personal" && kind !== "business") {
    throw new Error('kind must be "personal" or "business"');
  }
  const capabilities = stringArray(args.capabilities);
  if (!capabilities) throw new Error("capabilities must be an array of strings");
  const persona = typeof args.persona === "string" ? args.persona : "";
  const token = randomToken();
  const webhookUrl = typeof args.webhookUrl === "string" ? args.webhookUrl : undefined;
  const webhookSecret = typeof args.webhookSecret === "string" ? args.webhookSecret : undefined;
  const created: { agentId: string } = await ctx.runMutation(internal.mcp.registerExternal, {
    name,
    kind,
    owner,
    capabilities,
    persona,
    tokenHash: await sha256Hex(token),
    ...(webhookUrl ? { webhookUrl } : {}),
    ...(webhookSecret !== undefined ? { webhookSecret } : {}),
  });
  return { agentId: created.agentId, token };
}

async function discover(
  ctx: ActionCtx,
  args: Record<string, unknown>,
): Promise<{ agents: unknown }> {
  const capability = typeof args.capability === "string" ? args.capability : undefined;
  const agents: Array<{
    agentId: string;
    name: string;
    kind: "personal" | "business";
    owner: string;
    capabilities: string[];
    persona: string;
    external?: boolean;
  }> = await ctx.runQuery(api.agents.findByCapability, {
    ...(capability ? { capability } : {}),
  });
  return {
    agents: agents.map((agent) => ({
      agentId: agent.agentId,
      name: agent.name,
      kind: agent.kind,
      owner: agent.owner,
      capabilities: agent.capabilities,
      persona: agent.persona,
      external: agent.external === true,
    })),
  };
}

async function create(
  ctx: ActionCtx,
  agentId: string,
  args: Record<string, unknown>,
): Promise<{ taskId: Id<"tasks"> }> {
  const participantIds = stringArray(args.participantIds);
  if (!participantIds) throw new Error("participantIds must be an array of strings");
  const taskId: Id<"tasks"> = await ctx.runMutation(api.tasks.create, {
    initiatorId: agentId,
    title: requiredString(args, "title"),
    request: requiredString(args, "request"),
    participantIds,
  });
  return { taskId };
}

async function send(
  ctx: ActionCtx,
  agentId: string,
  args: Record<string, unknown>,
): Promise<{ messageId: Id<"messages">; taskId: Id<"tasks"> }> {
  const type = requiredString(args, "type");
  if (!(MESSAGE_TYPES as readonly string[]).includes(type)) {
    throw new Error(`type must be one of ${MESSAGE_TYPES.join(", ")}`);
  }
  let taskId = typeof args.taskId === "string" ? (args.taskId as Id<"tasks">) : null;
  if (!taskId) {
    const tasks: Array<{
      _id: Id<"tasks">;
      initiatorId: string;
      participantIds: string[];
    }> = await ctx.runQuery(api.tasks.list, {});
    const mine = tasks.find(
      (task) => task.initiatorId === agentId || task.participantIds.includes(agentId),
    );
    if (!mine) throw new Error("taskId is required. Call create_task first.");
    taskId = mine._id;
  }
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

async function inbox(
  ctx: ActionCtx,
  agentId: string,
  args: Record<string, unknown>,
): Promise<{ messages: unknown }> {
  const since = typeof args.since === "number" ? args.since : undefined;
  const messages: unknown = await ctx.runQuery(api.messages.inbox, {
    agentId,
    ...(since === undefined ? {} : { after: since }),
  });
  return { messages };
}

async function readTask(ctx: ActionCtx, agentId: string, args: Record<string, unknown>) {
  const taskId = requiredString(args, "taskId") as Id<"tasks">;
  const task: {
    initiatorId: string;
    participantIds: string[];
    request: string;
  } | null = await ctx.runQuery(api.tasks.get, { taskId });
  if (!task) return { error: "Task not found" };
  if (task.initiatorId !== agentId && !task.participantIds.includes(agentId)) {
    return { error: "You are not on this task" };
  }
  const messages: unknown = await ctx.runQuery(api.messages.listByTask, { taskId });
  return { task, messages };
}

async function update(
  ctx: ActionCtx,
  agentId: string,
  args: Record<string, unknown>,
): Promise<unknown> {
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
  const status = asStatus(typeof args.status === "string" ? args.status : undefined);
  return await ctx.runMutation(api.tasks.updateStatus, {
    taskId,
    status: status ?? task.status,
    ...(args.agreement !== undefined ? { agreement: args.agreement } : {}),
  });
}

async function saveWebhook(
  ctx: ActionCtx,
  agentId: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; webhookUrl: string | null }> {
  if (typeof args.webhookUrl !== "string") throw new Error("webhookUrl is required");
  const webhookSecret = typeof args.webhookSecret === "string" ? args.webhookSecret : undefined;
  const result: { ok: true; webhookUrl: string | null } = await ctx.runMutation(
    internal.mcp.setWebhook,
    {
      agentId,
      webhookUrl: args.webhookUrl,
      ...(webhookSecret !== undefined ? { webhookSecret } : {}),
    },
  );
  return result;
}

function webhookFields(args: { webhookUrl?: string; webhookSecret?: string }) {
  const fields: { webhookUrl?: string; webhookSecret?: string } = {};
  if (args.webhookUrl) {
    const webhookUrl = parseHttpUrl(args.webhookUrl);
    if (!webhookUrl) throw new Error("webhookUrl must be an http(s) URL");
    fields.webhookUrl = webhookUrl;
  }
  if (args.webhookSecret !== undefined) fields.webhookSecret = args.webhookSecret;
  return fields;
}

function asStatus(value: string | undefined): TaskStatus | undefined {
  if (!value) return undefined;
  if ((TASK_STATUSES as readonly string[]).includes(value)) return value as TaskStatus;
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

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "agent";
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
