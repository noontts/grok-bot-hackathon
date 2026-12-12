// OWNER: Noon — best-effort webhook delivery. No retries.
// Message mail and friend notifications share this POST. Failures are logged.

import { internal } from "./_generated/api";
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

async function postJson(webhookUrl: string, body: unknown, label: string): Promise<void> {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.warn(`webhook ${webhookUrl} returned ${response.status} for ${label}`);
    }
  } catch (error) {
    console.warn(`webhook delivery failed for ${label}`, error);
  }
}

export const deliver = internalAction({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const delivery = await ctx.runQuery(internal.messages.deliveryFor, {
      messageId: args.messageId,
    });
    if (!delivery) return;
    await postJson(delivery.webhookUrl, delivery.body, args.messageId);
  },
});

export const notify = internalAction({
  args: {
    webhookUrl: v.string(),
    label: v.string(),
    body: v.union(friendRequestBody, friendResponseBody),
  },
  handler: async (_ctx, args) => {
    await postJson(args.webhookUrl, args.body, args.label);
  },
});
