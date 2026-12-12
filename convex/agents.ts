// OWNER: Noon — Convex network layer (agents).
// TODO: Noon — paginate `list` and require auth before this deployment is shared.

import type { Id } from "./_generated/dataModel";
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
};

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
    await ctx.db.patch(existing._id, {
      name: draft.name,
      kind: draft.kind,
      owner: draft.owner,
      capabilities: draft.capabilities,
      persona: draft.persona,
      data: draft.data,
    });
    return { id: existing._id, created: false };
  }

  const id = await ctx.db.insert("agents", draft);
  return { id, created: true };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("agents").collect();
  },
});

export const getByAgentId = query({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
  },
});

export const findByCapability = query({
  args: {
    capability: v.optional(v.string()),
    kind: v.optional(agentKind),
  },
  handler: async (ctx, args) => {
    const agents = await ctx.db.query("agents").collect();
    return agents.filter((agent) => matchesAgentFilter(agent, args));
  },
});

export const register = mutation({
  args: agentArgs,
  handler: async (ctx, args) => {
    const { id } = await upsertAgent(ctx, args);
    return id;
  },
});
