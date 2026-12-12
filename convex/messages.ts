// OWNER: Noon — Convex network layer (messages).
// Stores and routes messages. Does not schedule a hosted brain.

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { v } from "convex/values";
import { contactBlock } from "./friends";
import {
  applyTransition,
  BROKER_ID,
  isClosed,
  MESSAGE_CAP,
  participantsWhoMustConfirm,
  type MessageType,
  type TaskStatus,
} from "./protocol";
import { messageType } from "./schema";

export type MessageDraft = {
  taskId: Id<"tasks">;
  from: string;
  to: string;
  type: MessageType;
  body: string;
  summary?: string;
  agreement?: unknown;
};

export type AppendResult =
  | { ok: true; messageId: Id<"messages">; status: TaskStatus }
  | { ok: false; error: string; httpStatus: number };

export async function insertMessage(
  ctx: MutationCtx,
  draft: MessageDraft,
): Promise<AppendResult> {
  const task = await ctx.db.get(draft.taskId);
  if (!task) return { ok: false, error: "Task not found", httpStatus: 404 };
  if (isClosed(task.status)) {
    return { ok: false, error: `Task is ${task.status}`, httpStatus: 409 };
  }
  if (draft.from === draft.to) {
    return { ok: false, error: "Sender and recipient must differ", httpStatus: 400 };
  }

  const prior = await ctx.db
    .query("messages")
    .withIndex("by_taskId", (q) => q.eq("taskId", draft.taskId))
    .collect();
  prior.sort((left, right) => left._creationTime - right._creationTime);

  const fromBroker = draft.from === BROKER_ID;
  if (fromBroker) {
    if (draft.type !== "inform") {
      return { ok: false, error: "The broker can only send inform", httpStatus: 400 };
    }
    const existing = prior.find((message) => message.from === BROKER_ID);
    if (existing) {
      return { ok: true, messageId: existing._id, status: task.status };
    }
  } else if (!task.participantIds.includes(draft.from)) {
    return { ok: false, error: "Sender is not a participant", httpStatus: 403 };
  }
  if (!task.participantIds.includes(draft.to)) {
    return { ok: false, error: "Recipient is not a participant", httpStatus: 400 };
  }

  if (draft.from !== BROKER_ID) {
    const gate = await contactBlock(ctx, draft.from, draft.to);
    if (!gate.ok) return gate;
  }

  const atCap = prior.length >= MESSAGE_CAP;
  const confirmingDeal = draft.type === "confirm" && task.status === "agreed";
  if (atCap && !confirmingDeal) {
    if (task.status !== "agreed") {
      await ctx.db.patch(task._id, { status: "failed" });
    }
    return {
      ok: false,
      error: `Message cap of ${MESSAGE_CAP} reached`,
      httpStatus: 409,
    };
  }

  const agreementProvided =
    draft.agreement !== undefined &&
    draft.agreement !== null &&
    typeof draft.agreement === "object" &&
    !Array.isArray(draft.agreement);

  const requiredConfirmers = participantsWhoMustConfirm(task.initiatorId, task.participantIds);
  const existingConfirmations = task.confirmations ?? [];
  const transition = applyTransition({
    status: task.status,
    type: draft.type,
    from: draft.from,
    prior: prior.map((message) => ({ from: message.from, type: message.type })),
    agreementProvided,
    requiredConfirmers,
    alreadyConfirmed: existingConfirmations.map((item) => item.agentId),
  });

  const duplicateConfirm = existingConfirmations.some((item) => item.agentId === draft.from);
  const recordConfirm =
    draft.type === "confirm" &&
    task.status === "agreed" &&
    requiredConfirmers.includes(draft.from) &&
    !duplicateConfirm;
  const confirmations = recordConfirm
    ? [...existingConfirmations, { agentId: draft.from, at: Date.now() }]
    : existingConfirmations;

  const messageId = await ctx.db.insert("messages", {
    taskId: draft.taskId,
    from: draft.from,
    to: draft.to,
    type: draft.type,
    body: draft.body,
    delivered: false,
    ...(draft.summary ? { summary: draft.summary } : {}),
  });

  if (transition.status !== task.status || transition.storeAgreement || recordConfirm) {
    await ctx.db.patch(task._id, {
      ...(transition.status !== task.status ? { status: transition.status } : {}),
      ...(transition.storeAgreement ? { agreement: draft.agreement } : {}),
      ...(recordConfirm ? { confirmations } : {}),
    });
  }

  await ctx.scheduler.runAfter(0, internal.webhooks.deliver, { messageId });
  await ctx.scheduler.runAfter(0, internal.broker.afterMessage, { messageId });

  return { messageId, ok: true, status: transition.status };
}

export const append = internalMutation({
  args: {
    taskId: v.id("tasks"),
    from: v.string(),
    to: v.string(),
    type: messageType,
    body: v.string(),
    summary: v.optional(v.string()),
    agreement: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    return await insertMessage(ctx, args);
  },
});

export const listByTask = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const messages = await ctx.db
      .query("messages")
      .withIndex("by_taskId", (q) => q.eq("taskId", args.taskId))
      .collect();
    return messages.sort((left, right) => left._creationTime - right._creationTime);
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

export const readForBroker = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message) return null;
    const task = await ctx.db.get(message.taskId);
    if (!task) return null;
    const thread = await ctx.db
      .query("messages")
      .withIndex("by_taskId", (q) => q.eq("taskId", message.taskId))
      .collect();
    thread.sort((left, right) => left._creationTime - right._creationTime);
    return { message, task, thread };
  },
});

export const deliveryFor = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message) return null;
    const recipient = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", message.to))
      .unique();
    if (!recipient?.webhookUrl) return null;
    return {
      webhookUrl: recipient.webhookUrl,
      ...(recipient.webhookSecret ? { webhookSecret: recipient.webhookSecret } : {}),
      agentId: recipient.agentId,
      taskId: message.taskId,
      body: {
        messageId: message._id,
        taskId: message.taskId,
        from: message.from,
        to: message.to,
        type: message.type,
        body: message.body,
        summary: message.summary ?? null,
        createdAt: message._creationTime,
      },
    };
  },
});

export const setSummary = internalMutation({
  args: { messageId: v.id("messages"), summary: v.string() },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message || message.summary) return;
    await ctx.db.patch(args.messageId, { summary: args.summary });
  },
});

export const setFlag = internalMutation({
  args: { messageId: v.id("messages"), flag: v.string() },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message || message.flag) return;
    await ctx.db.patch(args.messageId, { flag: args.flag });
  },
});

export const takeInbox = internalMutation({
  args: {
    agentId: v.string(),
    since: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_to", (q) => q.eq("to", args.agentId))
      .collect();
    const since = args.since ?? 0;
    const fresh = rows
      .filter((message) => message._creationTime >= since)
      .sort((left, right) => left._creationTime - right._creationTime);

    for (const message of fresh) {
      if (!message.delivered) {
        await ctx.db.patch(message._id, { delivered: true });
      }
    }

    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.agentId))
      .unique();
    if (agent) {
      await ctx.db.patch(agent._id, { lastSeen: Date.now() });
    }

    const tasks = new Map<string, string | null>();
    const messages = [];
    for (const message of fresh) {
      const key = message.taskId;
      let taskStatusValue = tasks.get(key);
      if (taskStatusValue === undefined) {
        const task = await ctx.db.get(message.taskId);
        taskStatusValue = task?.status ?? null;
        tasks.set(key, taskStatusValue);
      }
      messages.push({
        messageId: message._id,
        taskId: message.taskId,
        from: message.from,
        to: message.to,
        type: message.type,
        body: message.body,
        summary: message.summary ?? null,
        flag: message.flag ?? null,
        createdAt: message._creationTime,
        delivered: true,
        taskStatus: taskStatusValue,
      });
    }
    return messages;
  },
});
