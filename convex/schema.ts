// OWNER: Noon — Convex network layer (schema).
// TODO: Noon — add auth ownership checks before anyone outside the hackathon can write.

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const MESSAGE_TYPES = [
  "discover",
  "query",
  "propose",
  "counter",
  "accept",
  "reject",
  "inform",
  "confirm",
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

export const messageType = v.union(
  v.literal("discover"),
  v.literal("query"),
  v.literal("propose"),
  v.literal("counter"),
  v.literal("accept"),
  v.literal("reject"),
  v.literal("inform"),
  v.literal("confirm"),
);

export const TASK_STATUSES = [
  "open",
  "negotiating",
  "agreed",
  "confirmed",
  "failed",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const taskStatus = v.union(
  v.literal("open"),
  v.literal("negotiating"),
  v.literal("agreed"),
  v.literal("confirmed"),
  v.literal("failed"),
);

export const agentKind = v.union(v.literal("personal"), v.literal("business"));

export default defineSchema({
  agents: defineTable({
    agentId: v.string(),
    name: v.string(),
    kind: agentKind,
    owner: v.string(),
    capabilities: v.array(v.string()),
    persona: v.string(),
    // Mock calendar for personal agents, mock menu/availability for businesses.
    data: v.any(),
    // Optional. Set for MCP callers. In-house agents omit these.
    external: v.optional(v.boolean()),
    tokenHash: v.optional(v.string()),
    webhookUrl: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),
  })
    .index("by_agentId", ["agentId"])
    .index("by_tokenHash", ["tokenHash"]),

  tasks: defineTable({
    title: v.string(),
    request: v.string(),
    initiatorId: v.string(),
    participantIds: v.array(v.string()),
    status: taskStatus,
    agreement: v.optional(v.any()),
  }),

  messages: defineTable({
    taskId: v.id("tasks"),
    from: v.string(),
    to: v.string(),
    type: messageType,
    body: v.string(),
    summary: v.optional(v.string()),
  })
    .index("by_taskId", ["taskId"])
    .index("by_to", ["to"]),
});
