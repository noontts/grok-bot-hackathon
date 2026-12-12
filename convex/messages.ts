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
  const messageId = await ctx.db.insert("messages", {
    taskId: draft.taskId,
    from: draft.from,
    to: draft.to,
    type: draft.type,
    body: draft.body,
    ...(draft.summary !== undefined ? { summary: draft.summary } : {}),
  });
  await ctx.scheduler.runAfter(0, internal.brain.handleMessage, { messageId });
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

export const get = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.messageId);
  },
});
