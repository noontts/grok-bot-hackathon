/**
 * Fire-and-forget webhook for external agents.
 * Scheduled from `enqueueMessage` when the recipient is external and has `webhookUrl`.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";

const WEBHOOK_TIMEOUT_MS = 5000;

export const load = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message) return null;
    const agent = await ctx.db
      .query("agents")
      .withIndex("by_agentId", (q) => q.eq("agentId", message.to))
      .unique();
    if (!agent?.external || !agent.webhookUrl) return null;
    return {
      url: agent.webhookUrl,
      secret: agent.webhookSecret ?? "",
      payload: {
        event: "message" as const,
        messageId: message._id,
        taskId: message.taskId,
        from: message.from,
        to: message.to,
        type: message.type,
        summary: message.summary ?? "",
        body: message.body,
      },
    };
  },
});

export const push = internalAction({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args): Promise<null> => {
    const delivery = await ctx.runQuery(internal.webhook.load, {
      messageId: args.messageId,
    });
    if (!delivery) return null;
    const raw = JSON.stringify(delivery.payload);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-AgentLink-Event": "message",
    };
    if (delivery.secret) {
      const hex = await hmacSha256Hex(delivery.secret, raw);
      headers["X-AgentLink-Signature"] = hex;
      headers["X-Hub-Signature-256"] = `sha256=${hex}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const response = await fetch(delivery.url, {
        method: "POST",
        headers,
        body: raw,
        signal: controller.signal,
      });
      if (!response.ok) {
        console.error(
          `webhook failed for ${args.messageId}: ${delivery.url} returned ${response.status}`,
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`webhook failed for ${args.messageId}: ${delivery.url} ${reason}`);
    } finally {
      clearTimeout(timer);
    }
    return null;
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
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody),
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
