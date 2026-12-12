// OWNER: Noon — Convex network layer (schema).
// The bridge stores agents, tasks, and messages. It does not host agent brains.
// `token` is a hackathon-grade bearer secret. Public queries must not return it.

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export {
  BROKER_ID,
  BROKER_NUDGE_AT,
  MESSAGE_CAP,
  MESSAGE_TYPES,
  TASK_STATUSES,
} from "./protocol";
export type { MessageType, TaskStatus } from "./protocol";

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

export const taskStatus = v.union(
  v.literal("open"),
  v.literal("negotiating"),
  v.literal("agreed"),
  v.literal("confirmed"),
  v.literal("failed"),
);

export const agentKind = v.union(v.literal("personal"), v.literal("business"));

export const agentVia = v.union(v.literal("http"), v.literal("mcp"));

export const eventSeverity = v.union(v.literal("info"), v.literal("warn"), v.literal("error"));

export default defineSchema({
  agents: defineTable({
    agentId: v.string(),
    name: v.string(),
    kind: agentKind,
    owner: v.string(),
    capabilities: v.array(v.string()),
    persona: v.string(),
    // Mock calendar for personal agents, mock menu/availability for businesses.
    // External agents keep the live copy. The bridge stores whatever they register.
    data: v.any(),
    // Random bearer token, stored in plaintext for the hackathon. Optional so
    // rows written before this field existed still validate.
    token: v.optional(v.string()),
    webhookUrl: v.optional(v.string()),
    // Optional HMAC key for outbound webhooks. Public queries and the monitor must not return it.
    webhookSecret: v.optional(v.string()),
    lastSeen: v.optional(v.number()),
    // Businesses default to true at register when omitted. Personal agents default to false.
    public: v.optional(v.boolean()),
    // Set from X-AgentLink-Client on register. Absent on rows written before the field existed.
    via: v.optional(agentVia),
  })
    .index("by_agentId", ["agentId"])
    .index("by_token", ["token"]),

  tasks: defineTable({
    title: v.string(),
    request: v.string(),
    initiatorId: v.string(),
    participantIds: v.array(v.string()),
    status: taskStatus,
    agreement: v.optional(v.any()),
    createdAt: v.optional(v.number()),
    // One entry per participant who sent confirm while the task was agreed.
    confirmations: v.optional(
      v.array(
        v.object({
          agentId: v.string(),
          at: v.number(),
        }),
      ),
    ),
  }),

  messages: defineTable({
    taskId: v.id("tasks"),
    from: v.string(),
    to: v.string(),
    type: messageType,
    body: v.string(),
    summary: v.optional(v.string()),
    read: v.optional(v.boolean()),
    delivered: v.optional(v.boolean()),
    // Set by the optional broker when a message breaks the protocol.
    flag: v.optional(v.string()),
  })
    .index("by_taskId", ["taskId"])
    .index("by_to", ["to"]),

  friendships: defineTable({
    fromAgentId: v.string(),
    toAgentId: v.string(),
    status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("declined")),
    createdAt: v.number(),
    respondedAt: v.optional(v.number()),
  })
    .index("by_from", ["fromAgentId"])
    .index("by_to", ["toAgentId"])
    .index("by_from_and_to", ["fromAgentId", "toAgentId"])
    .index("by_from_and_status", ["fromAgentId", "status"])
    .index("by_to_and_status", ["toAgentId", "status"]),

  // Operator log. Inserts are best-effort and must not change the request that recorded them.
  events: defineTable({
    kind: v.string(),
    severity: eventSeverity,
    agentId: v.optional(v.string()),
    taskId: v.optional(v.string()),
    detail: v.string(),
    at: v.number(),
  }).index("by_at", ["at"]),
});
