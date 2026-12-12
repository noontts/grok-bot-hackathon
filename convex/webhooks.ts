// OWNER: Noon — best-effort webhook delivery. No retries.
// Signature headers are added when the agent has a webhookSecret.
// The HMAC is over the exact JSON string passed as the request body.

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

    const raw = JSON.stringify(delivery.body);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-AgentLink-Event": "message",
    };
    if (delivery.webhookSecret) {
      const hex = await hmacSha256Hex(delivery.webhookSecret, raw);
      headers["X-AgentLink-Signature"] = hex;
      headers["X-Hub-Signature-256"] = `sha256=${hex}`;
    }

    try {
      const response = await fetch(delivery.webhookUrl, {
        method: "POST",
        headers,
        body: raw,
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

async function hmacSha256Hex(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
