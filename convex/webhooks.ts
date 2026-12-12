// OWNER: Noon — best-effort webhook delivery. No retries.

import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { v } from "convex/values";

export const deliver = internalAction({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const delivery = await ctx.runQuery(internal.messages.deliveryFor, {
      messageId: args.messageId,
    });
    if (!delivery) return;

    try {
      const response = await fetch(delivery.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(delivery.body),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        console.warn(
          `webhook ${delivery.webhookUrl} returned ${response.status} for ${args.messageId}`,
        );
      }
    } catch (error) {
      console.warn(`webhook delivery failed for ${args.messageId}`, error);
    }
  },
});
