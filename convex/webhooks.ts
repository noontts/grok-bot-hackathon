// OWNER: Noon — best-effort webhook delivery. No retries.
// Message mail and friend notifications share this POST. Failures are logged.
// Default Convex runtime: Web Crypto, not node:crypto.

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

type WebhookEvent = "message" | "friend_request" | "friend_response";

async function hmacSha256Hex(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function webhookHeaders(
  event: WebhookEvent,
  rawBody: string,
  secret: string | undefined,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-AgentLink-Event": event,
  };
  if (!secret) return headers;
  const hex = await hmacSha256Hex(secret, rawBody);
  headers["X-Hub-Signature-256"] = `sha256=${hex}`;
  headers["X-AgentLink-Signature"] = hex;
  return headers;
}

async function postJson(
  webhookUrl: string,
  body: unknown,
  label: string,
  event: WebhookEvent,
  secret: string | undefined,
): Promise<void> {
  const rawBody = JSON.stringify(body);
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: await webhookHeaders(event, rawBody, secret),
      body: rawBody,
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
    await postJson(
      delivery.webhookUrl,
      delivery.body,
      args.messageId,
      "message",
      delivery.webhookSecret,
    );
  },
});

export const notify = internalAction({
  args: {
    webhookUrl: v.string(),
    label: v.string(),
    body: v.union(friendRequestBody, friendResponseBody),
    webhookSecret: v.optional(v.string()),
  },
  handler: async (_ctx, args) => {
    await postJson(args.webhookUrl, args.body, args.label, args.body.type, args.webhookSecret);
  },
});
