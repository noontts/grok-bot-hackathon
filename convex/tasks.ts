// OWNER: Noon — Convex network layer (tasks).
// Creates tasks and records status. Replies come from external agents.

import type { Id } from "./_generated/dataModel";
import { matchesAgentFilter } from "./agents";
import { insertMessage } from "./messages";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { v } from "convex/values";

function uniqueIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export const get = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.taskId);
  },
});

export const load = internalQuery({
  args: { taskId: v.string() },
  handler: async (ctx, args) => {
    let task = null;
    try {
      task = await ctx.db.get(args.taskId as Id<"tasks">);
    } catch {
      return null;
    }
    if (!task) return null;

    const thread = await ctx.db
      .query("messages")
      .withIndex("by_taskId", (q) => q.eq("taskId", task._id))
      .collect();
    thread.sort((left, right) => left._creationTime - right._creationTime);

    return {
      task: {
        taskId: task._id,
        title: task.title,
        request: task.request,
        initiatorId: task.initiatorId,
        participantIds: task.participantIds,
        status: task.status,
        agreement: task.agreement ?? null,
        createdAt: task.createdAt ?? task._creationTime,
      },
      thread: thread.map((message) => ({
        messageId: message._id,
        taskId: message.taskId,
        from: message.from,
        to: message.to,
        type: message.type,
        body: message.body,
        summary: message.summary ?? null,
        flag: message.flag ?? null,
        delivered: message.delivered ?? false,
        read: message.read ?? false,
        createdAt: message._creationTime,
      })),
    };
  },
});

export const updateStatus = mutation({
  args: {
    taskId: v.id("tasks"),
    status: v.union(
      v.literal("open"),
      v.literal("negotiating"),
      v.literal("agreed"),
      v.literal("confirmed"),
      v.literal("failed"),
    ),
    agreement: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error(`Task not found: ${args.taskId}`);
    await ctx.db.patch(args.taskId, {
      status: args.status,
      ...(args.agreement !== undefined ? { agreement: args.agreement } : {}),
    });
    return await ctx.db.get(args.taskId);
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("tasks").order("desc").collect();
  },
});

export const createFor = internalMutation({
  args: {
    title: v.string(),
    request: v.string(),
    initiatorId: v.string(),
    participantIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const participantIds = uniqueIds([args.initiatorId, ...args.participantIds]);
    for (const agentId of participantIds) {
      const agent = await ctx.db
        .query("agents")
        .withIndex("by_agentId", (q) => q.eq("agentId", agentId))
        .unique();
      if (!agent) {
        return {
          ok: false as const,
          error: `Unknown agent: ${agentId}`,
          httpStatus: 400,
        };
      }
    }

    const taskId = await ctx.db.insert("tasks", {
      title: args.title,
      request: args.request,
      initiatorId: args.initiatorId,
      participantIds,
      status: "open",
      createdAt: Date.now(),
    });
    return { ok: true as const, taskId, participantIds };
  },
});

// Dashboard demo helper. Opens a task and inserts discover messages.
// It does not generate a reply; external agents pick the messages up from /inbox.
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

    const taskId = await ctx.db.insert("tasks", {
      title,
      request,
      initiatorId,
      participantIds,
      status: "open",
      createdAt: Date.now(),
    });

    for (const business of businesses) {
      const inserted = await insertMessage(ctx, {
        taskId,
        from: initiatorId,
        to: business.agentId,
        type: "discover",
        body: request,
        summary: title,
      });
      if (!inserted.ok) {
        throw new Error(inserted.error);
      }
    }

    return { taskId, participantIds, matched: businesses.length };
  },
});
