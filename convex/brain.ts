// OWNER: Teammate 2 — agent brains.
// TODO(Teammate 2): improve prompts and per-kind strategy in buildPrompts.
// TODO(Teammate 2): tune TURN_CAP. Two business agents share one task budget.
// Outcomes are whatever Grok returns. This file must not invent accept/confirm/reject.

"use node";

import OpenAI from "openai";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { v } from "convex/values";
import {
  MESSAGE_TYPES,
  messageType,
  taskStatus,
  type MessageType,
  type TaskStatus,
} from "./schema";

const TURN_CAP = 10;
const MESSAGE_TYPE_SET = new Set<string>(MESSAGE_TYPES);

type Reply = {
  type: MessageType;
  body: string;
  summary?: string;
  agreement?: unknown;
};

function readEnv(name: string): string | undefined {
  const proc = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  const value = proc?.env?.[name];
  if (!value || value.trim() === "") return undefined;
  return value.trim();
}

function buildPrompts(input: {
  agent: {
    agentId: string;
    name: string;
    kind: string;
    persona: string;
    data: unknown;
  };
  task: {
    title: string;
    request: string;
    status: string;
    participantIds: string[];
    agreement?: unknown;
  };
  thread: Array<{ type: string; from: string; to: string; body: string }>;
}): { system: string; user: string } {
  // TODO(Teammate 2): replace this prompt. Keep the JSON shape the parser expects.
  const system = [
    `You are ${input.agent.name}, a ${input.agent.kind} agent on AgentLink.`,
    "Negotiate only as this agent. Use the persona and the JSON data below.",
    "Do not invent calendar slots, tables, or prices that are not in the data.",
    "",
    "Persona:",
    input.agent.persona,
    "",
    "Private data (SIMULATED demo JSON):",
    JSON.stringify(input.agent.data),
    "",
    "Reply with one JSON object and no markdown:",
    '{"type":"discover|query|propose|counter|accept|reject|inform|confirm","body":"...","summary":"...","agreement":{}}',
    "type is one of: discover, query, propose, counter, accept, reject, inform, confirm.",
    "body is the message the other agent should read.",
    "summary is one short line for the dashboard.",
    "Include agreement only when type is accept or confirm. Suggested keys: venue, date, time, partySize, priceThb, notes.",
    "Choose the type yourself from the persona and the data.",
  ].join("\n");

  const transcript = input.thread
    .map((message) => `[${message.type}] ${message.from} -> ${message.to}: ${message.body}`)
    .join("\n");

  const user = [
    `Task: ${input.task.title}`,
    `Request: ${input.task.request}`,
    `Status: ${input.task.status}`,
    `Participants: ${input.task.participantIds.join(", ")}`,
    `Existing agreement: ${
      input.task.agreement === undefined
        ? "none"
        : JSON.stringify(input.task.agreement)
    }`,
    "",
    "Thread, oldest first:",
    transcript || "(empty)",
    "",
    `The latest message is addressed to you (${input.agent.agentId}). Reply with JSON only.`,
  ].join("\n");

  return { system, user };
}

function parseReply(raw: string): Reply | null {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  if (typeof record.type !== "string" || !MESSAGE_TYPE_SET.has(record.type)) return null;
  if (typeof record.body !== "string" || record.body.trim() === "") return null;

  const summary =
    typeof record.summary === "string" && record.summary.trim() !== ""
      ? record.summary.trim()
      : undefined;
  const agreement =
    record.agreement !== null &&
    record.agreement !== undefined &&
    typeof record.agreement === "object" &&
    !Array.isArray(record.agreement)
      ? record.agreement
      : undefined;

  return {
    type: record.type as MessageType,
    body: record.body.trim(),
    summary,
    agreement,
  };
}

export const handleMessage = internalAction({
  args: { messageId: v.id("messages") },
  returns: v.union(
    v.null(),
    v.object({
      type: messageType,
      status: taskStatus,
    }),
  ),
  handler: async (ctx, args): Promise<{ type: MessageType; status: TaskStatus } | null> => {
    const message: Doc<"messages"> | null = await ctx.runQuery(internal.messages.get, {
      messageId: args.messageId,
    });
    if (!message) {
      console.warn("handleMessage: message not found", args.messageId);
      return null;
    }

    const task: Doc<"tasks"> | null = await ctx.runQuery(api.tasks.get, {
      taskId: message.taskId,
    });
    if (!task) {
      console.warn("handleMessage: task not found", message.taskId);
      return null;
    }

    if (task.status === "confirmed" || task.status === "failed") {
      console.log(`handleMessage: task ${task._id} is ${task.status}; stopping`);
      return null;
    }
    if (message.type === "confirm" || message.type === "reject") {
      console.log(`handleMessage: ${message.type} is terminal; not replying`);
      return null;
    }
    if (message.from === message.to) {
      console.warn("handleMessage: refusing to reply to a self-addressed message");
      return null;
    }

    const thread = await ctx.runQuery(api.messages.listByTask, {
      taskId: message.taskId,
    });
    if (thread.length >= TURN_CAP) {
      console.warn(
        `Turn cap of ${TURN_CAP} messages reached for task ${task._id}. Stopping so agents cannot loop.`,
      );
      return null;
    }

    const apiKey = readEnv("XAI_API_KEY");
    if (!apiKey) {
      console.warn(
        "XAI_API_KEY is not set in the Convex environment. Refusing to invent a negotiation outcome. Run: npx convex env set XAI_API_KEY <key>",
      );
      return null;
    }

    const agent = await ctx.runQuery(api.agents.getByAgentId, {
      agentId: message.to,
    });
    if (!agent) {
      console.warn(`handleMessage: no agent registered for recipient ${message.to}`);
      return null;
    }

    const model = readEnv("GROK_MODEL") ?? "grok-4";
    const prompts = buildPrompts({
      agent,
      task,
      thread,
    });

    console.log(
      `handleMessage: calling ${model} as ${agent.agentId} for message ${message._id}`,
    );

    let content = "";
    try {
      const client = new OpenAI({
        apiKey,
        baseURL: "https://api.x.ai/v1",
      });
      const completion = await client.chat.completions.create({
        model,
        temperature: 0.4,
        messages: [
          { role: "system", content: prompts.system },
          { role: "user", content: prompts.user },
        ],
      });
      content = completion.choices[0]?.message?.content ?? "";
    } catch (error) {
      console.error("handleMessage: Grok request failed", error);
      return null;
    }

    const reply = parseReply(content);
    if (!reply) {
      console.warn(
        "handleMessage: Grok reply was not the expected JSON. Not sending a fallback outcome.",
        content.slice(0, 500),
      );
      return null;
    }

    let status: TaskStatus = task.status;
    if (reply.type === "accept") status = "agreed";
    else if (reply.type === "confirm") status = "confirmed";
    else if (reply.type === "reject") status = "failed";
    else if (task.status === "open") status = "negotiating";

    const storeAgreement =
      reply.agreement !== undefined &&
      (reply.type === "accept" || reply.type === "confirm");

    // Update status before send. send schedules the next turn, which must
    // already see confirmed/failed and stop.
    if (status !== task.status || storeAgreement) {
      await ctx.runMutation(api.tasks.updateStatus, {
        taskId: task._id,
        status,
        ...(storeAgreement ? { agreement: reply.agreement } : {}),
      });
    }

    await ctx.runMutation(api.messages.send, {
      taskId: task._id,
      from: agent.agentId,
      to: message.from,
      type: reply.type,
      body: reply.body,
      ...(reply.summary !== undefined ? { summary: reply.summary } : {}),
    });

    return { type: reply.type, status };
  },
});
