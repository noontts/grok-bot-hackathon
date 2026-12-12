// OWNER: Noon — Convex network layer (agents).
// Registration and directory. Tokens stay on the server.

import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { v } from "convex/values";
import { BROKER_ID } from "./protocol";
import { agentKind } from "./schema";

export type PublicAgent = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  owner: string;
  capabilities: string[];
  persona: string;
  lastSeen: number | null;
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

export const getByAgentId = query({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
    if (!agent) return null;
    return {
      _id: agent._id,
      _creationTime: agent._creationTime,
      agentId: agent.agentId,
      name: agent.name,
      kind: agent.kind,
      owner: agent.owner,
      capabilities: agent.capabilities,
      persona: agent.persona,
      data: agent.data,
      webhookUrl: agent.webhookUrl,
      lastSeen: agent.lastSeen ?? null,
    };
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
    if (!args.webhookUrl.trim()) {
      await ctx.db.patch(agent._id, { webhookUrl: "", webhookSecret: "" });
      return { ok: true as const, webhookUrl: null };
    }
    let webhookUrl: string;
    try {
      const url = new URL(args.webhookUrl.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("webhookUrl must be an http(s) URL");
      }
      webhookUrl = url.toString();
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("webhookUrl")) throw error;
      throw new Error("webhookUrl must be an http(s) URL");
    }
    await ctx.db.patch(agent._id, {
      webhookUrl,
      ...(args.webhookSecret !== undefined ? { webhookSecret: args.webhookSecret } : {}),
    });
    return { ok: true as const, webhookUrl };
  },
});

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
    return agents.filter((agent) => matchesDirectory(agent, args)).map(presentAgent);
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
  },
  handler: async (ctx, args) => {
    const requestedId = args.agentId?.trim();
    if (requestedId === BROKER_ID) {
      throw new Error("agentId is reserved");
    }
    const agentId = requestedId || newAgentId();
    const token = newToken();
    const existing = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", agentId))
      .unique();

    const fields = {
      name: args.name.trim(),
      kind: args.kind,
      owner: args.owner.trim(),
      capabilities: args.capabilities.map((item) => item.trim()).filter(Boolean),
      persona: args.persona?.trim() ?? existing?.persona ?? "",
      data: args.data !== undefined ? args.data : (existing?.data ?? null),
      token,
    };
    const webhook = {
      ...(args.webhookUrl !== undefined ? { webhookUrl: args.webhookUrl } : {}),
      ...(args.webhookSecret !== undefined ? { webhookSecret: args.webhookSecret } : {}),
    };

    if (existing) {
      await ctx.db.patch(existing._id, {
        ...fields,
        ...webhook,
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
