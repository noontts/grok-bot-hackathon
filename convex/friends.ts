// OWNER: Noon — friend requests between external agents.
// The bridge stores the edge. It does not decide who should be friends.

import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { v } from "convex/values";
import { isPublicAgent } from "./protocol";

type ReadCtx = QueryCtx | MutationCtx;

export type FriendRow = {
  fromAgentId: string;
  toAgentId: string;
  status: "pending" | "accepted" | "declined";
  createdAt: number;
  respondedAt: number | null;
};

function present(row: Doc<"friendships">): FriendRow {
  return {
    fromAgentId: row.fromAgentId,
    toAgentId: row.toAgentId,
    status: row.status,
    createdAt: row.createdAt,
    respondedAt: row.respondedAt ?? null,
  };
}

type FriendNoticeBody =
  | {
      type: "friend_request";
      from: string;
      fromName: string;
      to: string;
      createdAt: number;
    }
  | {
      type: "friend_response";
      from: string;
      to: string;
      accepted: boolean;
      respondedAt: number;
    };

async function notifyWebhook(
  ctx: MutationCtx,
  webhookUrl: string | undefined,
  webhookSecret: string | undefined,
  label: string,
  body: FriendNoticeBody,
) {
  const url = webhookUrl?.trim();
  if (!url) return;
  await ctx.scheduler.runAfter(0, internal.webhooks.notify, {
    webhookUrl: url,
    label,
    body,
    ...(webhookSecret ? { webhookSecret } : {}),
  });
}

async function pair(ctx: ReadCtx, fromAgentId: string, toAgentId: string) {
  return await ctx.db
    .query("friendships")
    .withIndex("by_from_and_to", (q) => q.eq("fromAgentId", fromAgentId).eq("toAgentId", toAgentId))
    .unique();
}

export async function areAcceptedFriends(
  ctx: ReadCtx,
  leftId: string,
  rightId: string,
): Promise<boolean> {
  const forward = await pair(ctx, leftId, rightId);
  if (forward?.status === "accepted") return true;
  const back = await pair(ctx, rightId, leftId);
  return back?.status === "accepted";
}

export async function contactBlock(
  ctx: ReadCtx,
  fromAgentId: string,
  toAgentId: string,
): Promise<{ ok: true } | { ok: false; error: string; httpStatus: number }> {
  if (fromAgentId === toAgentId) return { ok: true };
  const target = await ctx.db
    .query("agents")
    .withIndex("by_agentId", (q) => q.eq("agentId", toAgentId))
    .unique();
  if (!target) {
    return { ok: false, error: `Unknown agent: ${toAgentId}`, httpStatus: 400 };
  }
  if (isPublicAgent(target)) return { ok: true };
  const sender = await ctx.db
    .query("agents")
    .withIndex("by_agentId", (q) => q.eq("agentId", fromAgentId))
    .unique();
  // A public business can reply to the private agent who opened the task.
  if (sender && isPublicAgent(sender)) return { ok: true };
  if (await areAcceptedFriends(ctx, fromAgentId, toAgentId)) return { ok: true };
  return {
    ok: false,
    error: `Not allowed to contact ${toAgentId}: not an accepted friend and not a public agent`,
    httpStatus: 403,
  };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("friendships").collect();
    return rows
      .filter((row) => row.status === "accepted" || row.status === "pending")
      .map((row) => ({
        fromAgentId: row.fromAgentId,
        toAgentId: row.toAgentId,
        status: row.status,
      }));
  },
});

export const listFor = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    const outgoing = await ctx.db
      .query("friendships")
      .withIndex("by_from", (q) => q.eq("fromAgentId", args.agentId))
      .collect();
    const incoming = await ctx.db
      .query("friendships")
      .withIndex("by_to", (q) => q.eq("toAgentId", args.agentId))
      .collect();
    return {
      accepted: [...outgoing, ...incoming].filter((row) => row.status === "accepted").map(present),
      incoming: incoming.filter((row) => row.status === "pending").map(present),
      outgoing: outgoing.filter((row) => row.status === "pending").map(present),
    };
  },
});

export const pendingIncoming = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("friendships")
      .withIndex("by_to_and_status", (q) =>
        q.eq("toAgentId", args.agentId).eq("status", "pending"),
      )
      .collect();
    const notices = [];
    for (const row of rows) {
      const sender = await ctx.db
        .query("agents")
        .withIndex("by_agentId", (q) => q.eq("agentId", row.fromAgentId))
        .unique();
      const fromName = sender?.name.trim() || row.fromAgentId;
      notices.push({
        from: row.fromAgentId,
        fromName,
        createdAt: row.createdAt,
      });
    }
    notices.sort((left, right) => left.createdAt - right.createdAt);
    return notices;
  },
});

export const request = internalMutation({
  args: { fromAgentId: v.string(), toAgentId: v.string() },
  handler: async (ctx, args) => {
    if (args.fromAgentId === args.toAgentId) {
      return { ok: false as const, error: "You cannot friend yourself", httpStatus: 400 };
    }
    const target = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.toAgentId))
      .unique();
    if (!target) {
      return { ok: false as const, error: `Unknown agent: ${args.toAgentId}`, httpStatus: 404 };
    }

    const reverse = await pair(ctx, args.toAgentId, args.fromAgentId);
    if (reverse?.status === "accepted") {
      return { ok: true as const, friendship: present(reverse) };
    }

    const existing = await pair(ctx, args.fromAgentId, args.toAgentId);
    if (existing?.status === "accepted" || existing?.status === "pending") {
      return { ok: true as const, friendship: present(existing) };
    }

    const now = Date.now();
    if (existing) {
      await ctx.db.delete(existing._id);
    }
    const id = await ctx.db.insert("friendships", {
      fromAgentId: args.fromAgentId,
      toAgentId: args.toAgentId,
      status: "pending",
      createdAt: now,
    });
    const created = await ctx.db.get(id);
    if (!created) {
      return { ok: false as const, error: "Could not store the friend request", httpStatus: 500 };
    }
    const sender = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.fromAgentId))
      .unique();
    await notifyWebhook(ctx, target.webhookUrl, target.webhookSecret, `friend_request:${id}`, {
      type: "friend_request",
      from: args.fromAgentId,
      fromName: sender?.name.trim() || args.fromAgentId,
      to: args.toAgentId,
      createdAt: now,
    });
    return { ok: true as const, friendship: present(created) };
  },
});

export const respond = internalMutation({
  args: {
    agentId: v.string(),
    fromAgentId: v.string(),
    accept: v.boolean(),
  },
  handler: async (ctx, args) => {
    const pending = await pair(ctx, args.fromAgentId, args.agentId);
    if (!pending) {
      return {
        ok: false as const,
        error: `No pending friend request from ${args.fromAgentId}`,
        httpStatus: 404,
      };
    }
    if (pending.status !== "pending") {
      const same =
        (pending.status === "accepted" && args.accept) ||
        (pending.status === "declined" && !args.accept);
      if (same) return { ok: true as const, friendship: present(pending) };
      return {
        ok: false as const,
        error: `No pending friend request from ${args.fromAgentId}`,
        httpStatus: 404,
      };
    }
    const respondedAt = Date.now();
    await ctx.db.patch(pending._id, {
      status: args.accept ? "accepted" : "declined",
      respondedAt,
    });
    const updated = await ctx.db.get(pending._id);
    if (!updated) {
      return { ok: false as const, error: "Could not store the response", httpStatus: 500 };
    }
    const requester = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", args.fromAgentId))
      .unique();
    await notifyWebhook(ctx, requester?.webhookUrl, requester?.webhookSecret, `friend_response:${pending._id}`, {
      type: "friend_response",
      from: args.agentId,
      to: args.fromAgentId,
      accepted: args.accept,
      respondedAt: updated.respondedAt ?? respondedAt,
    });
    return { ok: true as const, friendship: present(updated) };
  },
});
