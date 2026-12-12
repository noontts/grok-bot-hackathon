// OWNER: Noon — best-effort webhook delivery. No retries.
// Message mail and friend notifications share this POST. Failures are logged.

import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { internalAction } from "./_generated/server";
import { v } from "convex/values";

const friendRequestBody = v.object({
  type: v.literal("friend_request"),
  from: v.string(),
  fromName: v.string(),
  to: v.string(),
  createdAt: v.number(),
});

const friendResponseBody = v.object({
  type: v.literal("friend_response"),
  from: v.string(),
  to: v.string(),
  accepted: v.boolean(),
  respondedAt: v.number(),
});

async function recordWebhookFailure(
  ctx: ActionCtx,
  detail: string,
  meta: { agentId?: string; taskId?: string },
): Promise<void> {
  try {
    await ctx.runMutation(internal.events.record, {
      kind: "webhook",
      severity: "error",
      detail,
      ...(meta.agentId ? { agentId: meta.agentId } : {}),
      ...(meta.taskId ? { taskId: meta.taskId } : {}),
    });
  } catch (error) {
    console.warn("event record failed", error);
  }
}

async function postJson(
  ctx: ActionCtx,
  webhookUrl: string,
  body: unknown,
  label: string,
  meta: { agentId?: string; taskId?: string },
): Promise<void> {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.warn(`webhook ${webhookUrl} returned ${response.status} for ${label}`);
      await recordWebhookFailure(ctx, `Webhook returned ${response.status} for ${label}`, meta);
    }
  } catch (error) {
    console.warn(`webhook delivery failed for ${label}`, error);
    const reason = error instanceof Error ? error.name : "Error";
    await recordWebhookFailure(ctx, `Webhook delivery failed for ${label} (${reason})`, meta);
  }
}

export const deliver = internalAction({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const delivery = await ctx.runQuery(internal.messages.deliveryFor, {
      messageId: args.messageId,
    });
    if (!delivery) return;
    await postJson(ctx, delivery.webhookUrl, delivery.body, args.messageId, {
      agentId: delivery.agentId,
      taskId: delivery.taskId,
    });
  },
});

export const notify = internalAction({
  args: {
    webhookUrl: v.string(),
    label: v.string(),
    body: v.union(friendRequestBody, friendResponseBody),
  },
  handler: async (ctx, args) => {
    await postJson(ctx, args.webhookUrl, args.body, args.label, { agentId: args.body.to });
  },
});
