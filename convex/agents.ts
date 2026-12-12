// OWNER: Noon — Convex network layer (agents).
// TODO: Noon — paginate `list` and require auth before this deployment is shared.

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { agentKind } from "./schema";

export type AgentDraft = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  owner: string;
  capabilities: string[];
  persona: string;
  data: unknown;
  external?: boolean;
  tokenHash?: string;
  webhookUrl?: string;
  webhookSecret?: string;
};

function storedAgent(draft: AgentDraft) {
  return {
    agentId: draft.agentId,
    name: draft.name,
    kind: draft.kind,
    owner: draft.owner,
    capabilities: draft.capabilities,
    persona: draft.persona,
    data: draft.data,
    ...(draft.external !== undefined ? { external: draft.external } : {}),
    ...(draft.tokenHash !== undefined ? { tokenHash: draft.tokenHash } : {}),
    ...(draft.webhookUrl !== undefined ? { webhookUrl: draft.webhookUrl } : {}),
    ...(draft.webhookSecret !== undefined ? { webhookSecret: draft.webhookSecret } : {}),
  };
}

/** Drop credentials before a document is returned to the dashboard or another agent. */
export function publicAgent(agent: Doc<"agents">) {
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
    ...(agent.external !== undefined ? { external: agent.external } : {}),
  };
}

const agentArgs = {
  agentId: v.string(),
  name: v.string(),
  kind: agentKind,
  owner: v.string(),
  capabilities: v.array(v.string()),
  persona: v.string(),
  data: v.any(),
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

export async function upsertAgent(
  ctx: MutationCtx,
  draft: AgentDraft,
): Promise<{ id: Id<"agents">; created: boolean }> {
  const existing = await ctx.db
    .query("agents")
    .withIndex("by_agentId", (q) => q.eq("agentId", draft.agentId))
    .unique();

  if (existing) {
    await ctx.db.patch(existing._id, storedAgent(draft));
    return { id: existing._id, created: false };
  }

  const id = await ctx.db.insert("agents", storedAgent(draft));
  return { id, created: true };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const agents = await ctx.db.query("agents").collect();
    return agents.map((agent) => publicAgent(agent));
  },
});

export const getByAgentId = query({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
    return agent ? publicAgent(agent) : null;
  },
});

export const findByCapability = query({
  args: {
    capability: v.optional(v.string()),
    kind: v.optional(agentKind),
  },
  handler: async (ctx, args) => {
    const agents = await ctx.db.query("agents").collect();
    return agents
      .filter((agent) => matchesAgentFilter(agent, args))
      .map((agent) => publicAgent(agent));
  },
});

export const register = mutation({
  args: agentArgs,
  handler: async (ctx, args) => {
    const { id } = await upsertAgent(ctx, args);
    return id;
  },
});
