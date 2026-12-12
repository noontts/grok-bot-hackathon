// OWNER: Noon — Convex network layer (tasks).
// TODO: Noon — enforce the status lifecycle once the protocol is frozen.
// Grok may skip steps (open → agreed). Do not reject those transitions here.

import { matchesAgentFilter } from "./agents";
import { enqueueMessage } from "./messages";
import { taskStatus } from "./schema";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

function uniqueIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export const create = mutation({
  args: {
    title: v.string(),
    request: v.string(),
    initiatorId: v.string(),
    participantIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("tasks", {
      title: args.title,
      request: args.request,
      initiatorId: args.initiatorId,
      participantIds: uniqueIds(args.participantIds),
      status: "open",
    });
  },
});

export const get = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.taskId);
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("tasks").order("desc").collect();
  },
});

export const updateStatus = mutation({
  args: {
    taskId: v.id("tasks"),
    status: taskStatus,
    agreement: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) {
      throw new Error(`Task not found: ${args.taskId}`);
    }
    if (args.agreement !== undefined) {
      await ctx.db.patch(args.taskId, {
        status: args.status,
        agreement: args.agreement,
      });
    } else {
      await ctx.db.patch(args.taskId, { status: args.status });
    }
    return await ctx.db.get(args.taskId);
  },
});

// Shared by POST /tasks and the dashboard. One transaction:
// create (open) → find business agents → set participantIds → send discover.
export const open = mutation({
  args: {
    initiatorId: v.string(),
    title: v.string(),
    request: v.string(),
    capability: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const initiatorId = args.initiatorId.trim();
    const title = args.title.trim();
    const request = args.request.trim();
    const capability = args.capability?.trim() || undefined;
    if (!initiatorId || !title || !request) {
      throw new Error("initiatorId, title, and request are required");
    }

    const taskId = await ctx.db.insert("tasks", {
      title,
      request,
      initiatorId,
      participantIds: [initiatorId],
      status: "open",
    });

    const agents = await ctx.db.query("agents").collect();
    const businesses = agents.filter(
      (agent) =>
        agent.agentId !== initiatorId &&
        matchesAgentFilter(agent, { capability, kind: "business" }),
    );
    const participantIds = uniqueIds([
      initiatorId,
      ...businesses.map((agent) => agent.agentId),
    ]);
    await ctx.db.patch(taskId, { participantIds });

    for (const business of businesses) {
      await enqueueMessage(ctx, {
        taskId,
        from: initiatorId,
        to: business.agentId,
        type: "discover",
        body: request,
        summary: title,
      });
    }

    console.log(
      `tasks.open ${taskId} matched ${businesses.length} business agent(s)` +
        (capability ? ` for capability "${capability}"` : " (any capability)"),
    );

    return { taskId, participantIds, matched: businesses.length };
  },
});
