// OWNER: Noon — best-effort operator events.
// A failed insert is swallowed. Callers still return the original HTTP result.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { eventSeverity } from "./schema";

const SEVERITIES = new Set(["info", "warn", "error"]);

export type EventSeverity = "info" | "warn" | "error";

export type EventWrite = {
  kind: string;
  severity: EventSeverity;
  detail: string;
  agentId?: string;
  taskId?: string;
};

function redact(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer redacted")
    .replace(/\bsk-[A-Za-z0-9_-]+\b/g, "sk-redacted")
    .replace(/\bxai-[A-Za-z0-9_-]+\b/g, "xai-redacted")
    .replace(/\b[a-f0-9]{64}\b/gi, "[redacted]");
}

function clean(input: EventWrite) {
  const kind = input.kind.replace(/\s+/g, " ").trim().slice(0, 64) || "event";
  const severity: EventSeverity = SEVERITIES.has(input.severity) ? input.severity : "error";
  let detail = redact(input.detail.replace(/\s+/g, " ").trim());
  if (!detail) detail = kind;
  detail = detail.slice(0, 500);
  const agentId = input.agentId?.trim().slice(0, 64) || undefined;
  const taskId = input.taskId?.trim().slice(0, 128) || undefined;
  return {
    kind,
    severity,
    detail,
    at: Date.now(),
    ...(agentId ? { agentId } : {}),
    ...(taskId ? { taskId } : {}),
  };
}

export const record = internalMutation({
  args: {
    kind: v.string(),
    severity: eventSeverity,
    detail: v.string(),
    agentId: v.optional(v.string()),
    taskId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    try {
      await ctx.db.insert("events", clean(args));
      return { ok: true as const };
    } catch (error) {
      console.warn("event insert failed", error);
      return { ok: false as const };
    }
  },
});

export async function noteEvent(ctx: ActionCtx, input: EventWrite): Promise<void> {
  try {
    const row = clean(input);
    await ctx.runMutation(internal.events.record, {
      kind: row.kind,
      severity: row.severity,
      detail: row.detail,
      ...(row.agentId ? { agentId: row.agentId } : {}),
      ...(row.taskId ? { taskId: row.taskId } : {}),
    });
  } catch (error) {
    console.warn("event record failed", error);
  }
}
