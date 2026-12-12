// OWNER: Noon — Convex network layer (agents).
// Registration and directory. Tokens and webhook secrets stay on the server.

import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { v } from "convex/values";
import { BROKER_ID, isPublicAgent } from "./protocol";
import { agentKind, agentVia } from "./schema";

export type PublicAgent = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  owner: string;
  capabilities: string[];
  persona: string;
  lastSeen: number | null;
  public: boolean;
};

export function matchesAgentFilter(
  agent: { kind: "personal" | "business"; capabilities: string[] },
  filter: { capability?: string; kind?: "personal" | "business" },
): boolean {
  if (filter.kind && agent.kind !== filter.kind) return false;
  const capability = filter.capability?.trim().toLowerCase();
  if (!capability) return true;
  return agent.capabilities.some((item) => item.toLowerCase() === capability);
}

export function presentAgent(agent: Doc<"agents">): PublicAgent {
  return {
    agentId: agent.agentId,
    name: agent.name,
    kind: agent.kind,
    owner: agent.owner,
    capabilities: agent.capabilities,
    persona: agent.persona,
    lastSeen: agent.lastSeen ?? null,
    public: isPublicAgent(agent),
  };
}

function matchesDirectory(
  agent: Doc<"agents">,
  filter: { capability?: string; q?: string },
): boolean {
  if (!matchesAgentFilter(agent, { capability: filter.capability })) return false;
  const q = filter.q?.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    agent.agentId,
    agent.name,
    agent.owner,
    agent.kind,
    agent.persona,
    ...agent.capabilities,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newAgentId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `agent_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const agents = await ctx.db.query("agents").collect();
    return agents.map(presentAgent);
  },
});

export const directory = query({
  args: {
    capability: v.optional(v.string()),
    q: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const agents = await ctx.db.query("agents").collect();
    return agents
      .filter((agent) => isPublicAgent(agent) && matchesDirectory(agent, args))
      .map(presentAgent);
  },
});

export async function acceptedFriendIds(ctx: QueryCtx, agentId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const outgoing = await ctx.db
    .query("friendships")
    .withIndex("by_from_and_status", (q) => q.eq("fromAgentId", agentId).eq("status", "accepted"))
    .collect();
  const incoming = await ctx.db
    .query("friendships")
    .withIndex("by_to_and_status", (q) => q.eq("toAgentId", agentId).eq("status", "accepted"))
    .collect();
  for (const row of outgoing) ids.add(row.toAgentId);
  for (const row of incoming) ids.add(row.fromAgentId);
  return ids;
}

// Authenticated directory: accepted friends and public agents. Called from HTTP
// after the bearer token is checked, so viewerId cannot be spoofed by a client.
export const listVisible = internalQuery({
  args: {
    viewerId: v.string(),
    capability: v.optional(v.string()),
    q: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const friendIds = await acceptedFriendIds(ctx, args.viewerId);
    const agents = await ctx.db.query("agents").collect();
    return agents
      .filter((agent) => {
        if (!matchesDirectory(agent, args)) return false;
        return isPublicAgent(agent) || friendIds.has(agent.agentId);
      })
      .map(presentAgent);
  },
});

export const getByToken = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    if (!args.token) return null;
    return await ctx.db
      .query("agents")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();
  },
});

export const getInternal = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
  },
});

export const touch = internalMutation({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
    if (!agent) return;
    await ctx.db.patch(agent._id, { lastSeen: Date.now() });
  },
});

export const register = internalMutation({
  args: {
    agentId: v.optional(v.string()),
    name: v.string(),
    kind: agentKind,
    owner: v.string(),
    capabilities: v.array(v.string()),
    persona: v.optional(v.string()),
    data: v.optional(v.any()),
    webhookUrl: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),
    public: v.optional(v.boolean()),
    via: v.optional(agentVia),
  },
  handler: async (ctx, args) => {
    const requestedId = args.agentId?.trim();
    if (requestedId === BROKER_ID) {
      throw new Error("agentId is reserved");
    }
    const agentId = requestedId || newAgentId();
    const existing = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", agentId))
      .unique();

    // A new row gets a token. Re-register keeps the token already stored.
    // POST /agents/register only reaches this path for an existing id after
    // the bearer token matches that row.
    const token = existing?.token || newToken();

    const isPublic =
      args.public !== undefined
        ? args.public
        : existing?.public !== undefined
          ? existing.public
          : args.kind === "business";

    const fields = {
      name: args.name.trim(),
      kind: args.kind,
      owner: args.owner.trim(),
      capabilities: args.capabilities.map((item) => item.trim()).filter(Boolean),
      persona: args.persona?.trim() ?? existing?.persona ?? "",
      data: args.data !== undefined ? args.data : (existing?.data ?? null),
      token,
      public: isPublic,
      via: args.via ?? existing?.via ?? "http",
    };

    if (existing) {
      await ctx.db.patch(existing._id, {
        ...fields,
        ...(args.webhookUrl !== undefined ? { webhookUrl: args.webhookUrl } : {}),
        ...(args.webhookSecret !== undefined ? { webhookSecret: args.webhookSecret } : {}),
      });
    } else {
      await ctx.db.insert("agents", {
        agentId,
        ...fields,
        ...(args.webhookUrl ? { webhookUrl: args.webhookUrl } : {}),
        ...(args.webhookSecret ? { webhookSecret: args.webhookSecret } : {}),
      });
    }

    return { agentId, token };
  },
});
