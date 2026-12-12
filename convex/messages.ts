// OWNER: Noon — Convex network layer (messages).
// TODO: Noon — only task participants should be able to read or send.

import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { internalQuery, mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { messageType, type MessageType } from "./schema";

export type MessageDraft = {
  taskId: Id<"tasks">;
  from: string;
  to: string;
  type: MessageType;
  body: string;
  summary?: string;
};

export async function enqueueMessage(
  ctx: MutationCtx,
  draft: MessageDraft,
): Promise<Id<"messages">> {
  const task = await ctx.db.get(draft.taskId);
  if (!task) throw new Error(`Task not found: ${draft.taskId}`);

  const recipient = await ctx.db
    .query("agents")
    .withIndex("by_agentId", (q) => q.eq("agentId", draft.to))
    .unique();
  if (!recipient) throw new Error(`Unknown agent: ${draft.to}`);

  const messageId = await ctx.db.insert("messages", {
    taskId: draft.taskId,
    from: draft.from,
    to: draft.to,
    type: draft.type,
    body: draft.body,
    ...(draft.summary !== undefined ? { summary: draft.summary } : {}),
  });

  const participantIds = new Set(task.participantIds);
  participantIds.add(draft.from);
  participantIds.add(draft.to);
  if (participantIds.size !== task.participantIds.length) {
    await ctx.db.patch(task._id, { participantIds: [...participantIds] });
  }

  await ctx.scheduler.runAfter(0, internal.brain.handleMessage, { messageId });
  if (recipient.external === true && recipient.webhookUrl) {
    await ctx.scheduler.runAfter(0, internal.webhook.push, { messageId });
  }
  return messageId;
}

export const send = mutation({
  args: {
    taskId: v.id("tasks"),
    from: v.string(),
    to: v.string(),
    type: messageType,
    body: v.string(),
    summary: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await enqueueMessage(ctx, args);
  },
});

export const listByTask = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("messages")
      .withIndex("by_taskId", (q) => q.eq("taskId", args.taskId))
      .collect();
  },
});

export const listRecent = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
    const recent = await ctx.db.query("messages").order("desc").take(limit);
    return recent.reverse();
  },
});

export const inbox = query({
  args: {
    agentId: v.string(),
    after: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_to", (q) => q.eq("to", args.agentId))
      .collect();
    const filtered = rows
      .filter((message) => args.after === undefined || message._creationTime > args.after)
      .sort((a, b) => a._creationTime - b._creationTime);
    const result = [];
    for (const message of filtered) {
      const task = await ctx.db.get(message.taskId);
      result.push({
        ...message,
        taskTitle: task?.title ?? null,
        taskRequest: task?.request ?? null,
        taskStatus: task?.status ?? null,
      });
    }
    return result;
  },
});

export const get = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.messageId);
  },
});
