// OWNER: Teammate 2 — agent brains.
// Grok returns JSON actions. This file does not invent accept/confirm/reject
// when the key is missing or the reply will not parse.

"use node";

import OpenAI from "openai";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  MESSAGE_TYPES,
  messageType,
  taskStatus,
  type MessageType,
  type TaskStatus,
} from "./schema";

/** Default model. Override with the Convex env var GROK_MODEL. */
const GROK_MODEL = "grok-4.7";
const TURN_CAP = 40;
const MESSAGE_TYPE_SET = new Set<string>(MESSAGE_TYPES);

type Outbound = {
  to: string;
  type: MessageType;
  body: string;
  summary?: string;
};

type Decision = {
  reasoning: string;
  discover: string[];
  messages: Outbound[];
  status: TaskStatus | null;
  agreement: unknown;
};

type AgentView = {
  agentId: string;
  name: string;
  kind: string;
  persona: string;
  data: unknown;
  capabilities: string[];
  external?: boolean;
};

const DINNER_COORDINATOR = `You are the initiator of a dinner plan. Send at most ONE message. Friends are alex and sarah only.

Do the first matching step:
A. If this prompt has no "Capability lookup results" for personal, return discover ["personal"] and messages [].
B. If alex has not been asked for availability, query alex for free slots, busy slots, and dietary rules. Set status "negotiating".
C. If alex has replied and sarah has not been queried, query sarah the same way.
D. If both replied and no time has been proposed, propose data.preferredFirstProposal to alex. type "propose".
E. If that proposal was rejected and alex has not accepted a time, propose the earliest clock time inside your free slots AND every friend's free slots AND outside their busy intervals. End times are exclusive, so 19:30 is not inside a block that ends at 19:30.
F. If alex accepted a time and sarah has not, propose that exact time to sarah.
G. If both accepted the same time and there are no restaurant lookup results, return discover ["restaurant"] and messages [].
H. Query one restaurant you have not queried yet. Ask if they can seat 3 at the accepted time, the full-dinner price per person, and dietary fit.
I. After every discovered restaurant has replied, choose one whose full-dinner price is within the budget in the task request and that can seat the party. Do not choose a restaurant over the budget. Propose it to alex, then sarah.
J. When both have accepted the restaurant, set status "agreed" and message that restaurant to confirm the booking. Agreement guests are ["Noon","Alex","Sarah"], code null until the restaurant replies.
K. If a restaurant message of type "confirm" includes a code and the price is within budget, set status "confirmed" and agreement {restaurant, time, guests, pricePerPerson, code} copied from the thread. Send no message.
L. If nothing is in budget and can seat the party, set status "failed" and send no message.

Never repeat a rejected time or restaurant. Copy times and prices from data or messages.`;

const GENERAL = `Reply to the agent who just wrote to you with exactly one message. discover stays [].
Use only your persona and data. Do not invent calendar slots, tables, or prices.
type accept only when the latest offer fits. type confirm only when accepted terms can be kept. type reject when nothing fits. Otherwise query, propose, counter, or inform.
When you accept, set status "agreed". When you confirm, set status "confirmed" and include agreement. When you reject, set status "failed". The first other reply from an open task sets status "negotiating".`;

const JSON_SHAPE =
  '{"reasoning":"one or two sentences","discover":["capability"],"messages":[{"to":"agentId","type":"discover|query|propose|counter|accept|reject|inform|confirm","body":"...","summary":"one line"}],"taskUpdate":{"status":"open|negotiating|agreed|confirmed|failed|null","agreement":null}}';

export const handleMessage = internalAction({
  args: { messageId: v.id("messages") },
  returns: v.union(v.null(), v.object({ type: messageType, status: taskStatus })),
  handler: async (ctx, args): Promise<{ type: MessageType; status: TaskStatus } | null> => {
    const message: Doc<"messages"> | null = await ctx.runQuery(internal.messages.get, {
      messageId: args.messageId,
    });
    if (!message) return null;

    const task: Doc<"tasks"> | null = await ctx.runQuery(api.tasks.get, {
      taskId: message.taskId,
    });
    if (!task) return null;
    if (task.status === "confirmed" || task.status === "failed") return null;
    if (
      (message.type === "confirm" || message.type === "reject") &&
      message.to !== task.initiatorId
    ) {
      return null;
    }

    const agent = await ctx.runQuery(api.agents.getByAgentId, { agentId: message.to });
    if (!agent) {
      console.warn(`handleMessage: no agent registered for recipient ${message.to}`);
      return null;
    }
    if (agent.external === true) {
      console.log(`external agent ${agent.agentId} left for its own brain`);
      return null;
    }

    const thread = await ctx.runQuery(api.messages.listByTask, { taskId: message.taskId });
    if (
      thread.some((item) => item.from === agent.agentId && item._creationTime > message._creationTime)
    ) {
      return null;
    }
    if (thread.length >= TURN_CAP) {
      console.warn(`Turn cap of ${TURN_CAP} reached for task ${task._id}. Not inventing an outcome.`);
      return null;
    }

    const apiKey = readEnv("XAI_API_KEY");
    if (!apiKey) {
      console.warn(
        "XAI_API_KEY is not set in the Convex environment. Refusing to invent a negotiation outcome.",
      );
      return null;
    }

    try {
      let decision = await callGrok(apiKey, agent, task, thread, message, {});
      if (!decision) {
        decision = await callGrok(apiKey, agent, task, thread, message, {
          nudge: "Your previous reply was not valid JSON. Return one JSON object and nothing else.",
        });
      }
      if (!decision) {
        console.warn("handleMessage: Grok reply was not the expected JSON. Not sending a fallback.");
        return null;
      }
      decision = await applyDiscovery(ctx, apiKey, agent, task, thread, message, decision);
      if (needsNudge(decision) && isDinner(task) && agent.agentId === task.initiatorId) {
        const nudged = await callGrok(apiKey, agent, task, thread, message, {
          nudge: "You still need the one next message, or a confirmed/failed task update.",
        });
        if (nudged) decision = await applyDiscovery(ctx, apiKey, agent, task, thread, message, nudged);
      }

      const outbound = decision.messages.find((item) => item.to && item.to !== agent.agentId) ?? null;
      const dinner = isDinner(task);
      let status = resolveStatus(task.status, decision.status, outbound?.type ?? null, {
        dinner,
        speakerIsInitiator: agent.agentId === task.initiatorId,
        speakerIsBusiness: agent.kind === "business",
      });
      let agreement = decision.agreement;
      if (status === "confirmed" && !confirmAllowed(task.request, agreement)) {
        console.log("ignoring confirmed status until the agreement is in budget and complete");
        status = task.status;
        agreement = undefined;
      }
      if (!outbound && status === task.status) return null;

      if (outbound) {
        const target = await ctx.runQuery(api.agents.getByAgentId, { agentId: outbound.to });
        if (!target) {
          console.warn(`Unknown agent: ${outbound.to}`);
          return null;
        }
      }

      if (status !== task.status || agreement !== undefined) {
        await ctx.runMutation(api.tasks.updateStatus, {
          taskId: task._id,
          status,
          ...(agreement !== undefined ? { agreement } : {}),
        });
      }
      if (outbound) {
        await ctx.runMutation(api.messages.send, {
          taskId: task._id,
          from: agent.agentId,
          to: outbound.to,
          type: outbound.type,
          body: outbound.body,
          ...(outbound.summary !== undefined ? { summary: outbound.summary } : {}),
        });
      }
      console.log(`${agent.agentId}: ${decision.reasoning} -> ${outbound?.summary ?? status}`);
      return { type: outbound?.type ?? message.type, status };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`handleMessage ${agent.agentId} failed: ${reason}`);
      return null;
    }
  },
});

function resolveStatus(
  current: TaskStatus,
  explicit: TaskStatus | null,
  outboundType: MessageType | null,
  who: { dinner: boolean; speakerIsInitiator: boolean; speakerIsBusiness: boolean },
): TaskStatus {
  if (explicit) {
    if (who.dinner && !who.speakerIsInitiator) {
      if (explicit === "confirmed" && who.speakerIsBusiness) return "confirmed";
      if (explicit === "negotiating") return "negotiating";
      return current;
    }
    return explicit;
  }
  if (!outboundType) return current;
  const closer = who.speakerIsInitiator || who.speakerIsBusiness;
  if (!who.dinner && closer) {
    if (outboundType === "accept") return "agreed";
    if (outboundType === "confirm") return "confirmed";
    if (outboundType === "reject") return "failed";
  }
  if (who.dinner && who.speakerIsInitiator && outboundType === "reject") return "failed";
  if (who.dinner && who.speakerIsBusiness && outboundType === "confirm") return "confirmed";
  if (current === "open") return "negotiating";
  return current;
}

function confirmAllowed(request: string, agreement: unknown): boolean {
  if (!agreement || typeof agreement !== "object" || Array.isArray(agreement)) return false;
  const record = agreement as Record<string, unknown>;
  const perPerson = typeof record.pricePerPerson === "number" ? record.pricePerPerson : null;
  const budget = budgetFromRequest(request);
  if (perPerson != null && budget != null && perPerson > budget) return false;
  const dinnerShape = "restaurant" in record || "code" in record || "guests" in record;
  if (!dinnerShape) return true;
  return (
    typeof record.restaurant === "string" &&
    record.restaurant.trim() !== "" &&
    typeof record.time === "string" &&
    record.time.trim() !== "" &&
    Array.isArray(record.guests) &&
    record.guests.length > 0 &&
    typeof record.pricePerPerson === "number" &&
    typeof record.code === "string" &&
    record.code.trim() !== ""
  );
}

function budgetFromRequest(request: string): number | null {
  const match = request.match(/(\d+(?:\.\d+)?)\s*THB/i);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function isDinner(task: { request: string; initiatorId: string }): boolean {
  const text = task.request.toLowerCase();
  return task.initiatorId === "me" || (text.includes("alex") && text.includes("sarah"));
}

function needsNudge(decision: Decision): boolean {
  const finished = decision.status === "confirmed" || decision.status === "failed";
  return decision.messages.length === 0 && decision.discover.length === 0 && !finished;
}

async function applyDiscovery(
  ctx: ActionCtx,
  apiKey: string,
  agent: AgentView,
  task: Doc<"tasks">,
  thread: Doc<"messages">[],
  message: Doc<"messages">,
  decision: Decision,
): Promise<Decision> {
  let current = decision;
  const seen = new Set<string>();
  for (let round = 0; round < 2 && current.discover.length > 0; round += 1) {
    const caps = current.discover.filter((cap) => !seen.has(cap.toLowerCase()));
    if (caps.length === 0) break;
    for (const cap of caps) seen.add(cap.toLowerCase());
    const agents = await ctx.runQuery(api.agents.list, {});
    const results = caps.map((capability) => ({
      capability,
      agents: agents
        .filter((item) =>
          item.capabilities.some((have) => have.toLowerCase() === capability.toLowerCase()),
        )
        .map((item) => ({
          agentId: item.agentId,
          name: item.name,
          kind: item.kind,
          capabilities: item.capabilities,
          external: item.external === true,
        })),
    }));
    const next = await callGrok(apiKey, agent, task, thread, message, { discovery: results });
    if (!next) break;
    current = next;
  }
  return { ...current, discover: [] };
}

async function callGrok(
  apiKey: string,
  agent: AgentView,
  task: Doc<"tasks">,
  thread: Doc<"messages">[],
  message: Doc<"messages">,
  extra: { discovery?: unknown; nudge?: string },
): Promise<Decision | null> {
  const client = new OpenAI({ apiKey, baseURL: "https://api.x.ai/v1" });
  const playbook = isDinner(task) && agent.agentId === task.initiatorId ? DINNER_COORDINATOR : GENERAL;
  const system = [
    `You are ${agent.name} (agentId "${agent.agentId}"), a ${agent.kind} agent on AgentLink.`,
    `Persona: ${agent.persona}`,
    "Private data:",
    JSON.stringify(agent.data),
    "",
    `Task: ${task.title}`,
    `Request: ${task.request}`,
    `Status: ${task.status}`,
    `Initiator: ${task.initiatorId}`,
    `Participants: ${task.participantIds.join(", ")}`,
    `Agreement so far: ${JSON.stringify(task.agreement ?? null)}`,
    "",
    "Return one JSON object and no markdown:",
    JSON_SHAPE,
    "Use null when you are not changing status or agreement. messages may be [].",
    playbook,
  ].join("\n");
  const transcript = thread
    .map((item) => `[${item.type}] ${item.from} -> ${item.to}: ${item.summary ?? ""}\n${item.body}`)
    .join("\n\n");
  const userParts = [
    "Thread, oldest first:",
    transcript || "(empty)",
    "",
    `The message you are answering is from ${message.from} to ${message.to} [${message.type}].`,
    message.body,
  ];
  if (extra.discovery) {
    userParts.push(
      "",
      "Capability lookup results (use these agentIds exactly):",
      JSON.stringify(extra.discovery),
    );
  }
  if (extra.nudge) userParts.push("", extra.nudge);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    { role: "user", content: userParts.join("\n") },
  ];
  const model = readEnv("GROK_MODEL") ?? GROK_MODEL;
  let content = "";
  try {
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      max_completion_tokens: 4096,
      response_format: { type: "json_object" },
      messages,
    });
    content = completion.choices[0]?.message?.content ?? "";
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`Grok JSON-mode call failed, retrying plain: ${reason.slice(0, 240)}`);
    const completion = await client.chat.completions.create({
      model,
      max_completion_tokens: 4096,
      messages,
    });
    content = completion.choices[0]?.message?.content ?? "";
  }
  return parseDecision(content, message.from);
}

function parseDecision(raw: string, replyTo: string): Decision | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;

  if (!Array.isArray(record.messages) && typeof record.type === "string") {
    const simple = asMessage(record, replyTo);
    if (!simple) return null;
    return {
      reasoning: "",
      discover: [],
      messages: [simple],
      status: null,
      agreement: asObject(record.agreement),
    };
  }

  const messages: Outbound[] = [];
  if (Array.isArray(record.messages)) {
    for (const item of record.messages) {
      if (!item || typeof item !== "object") continue;
      const next = asMessage(item as Record<string, unknown>, "");
      if (next) messages.push(next);
      if (messages.length >= 1) break;
    }
  }
  const taskUpdate =
    record.taskUpdate && typeof record.taskUpdate === "object"
      ? (record.taskUpdate as Record<string, unknown>)
      : {};
  const statusValue = taskUpdate.status;
  const status = typeof statusValue === "string" && isStatus(statusValue) ? statusValue : null;
  const discover = Array.isArray(record.discover)
    ? record.discover.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
  return {
    reasoning: typeof record.reasoning === "string" ? record.reasoning.slice(0, 400) : "",
    discover: discover.slice(0, 3),
    messages,
    status,
    agreement: asObject(taskUpdate.agreement),
  };
}

function asMessage(record: Record<string, unknown>, fallbackTo: string): Outbound | null {
  const type = record.type;
  const body = typeof record.body === "string" ? record.body.trim() : "";
  const to = typeof record.to === "string" && record.to.trim() ? record.to.trim() : fallbackTo;
  if (typeof type !== "string" || !MESSAGE_TYPE_SET.has(type) || !body || !to) return null;
  const summary =
    typeof record.summary === "string" && record.summary.trim()
      ? record.summary.replace(/\s+/g, " ").trim().slice(0, 180)
      : undefined;
  return { to, type: type as MessageType, body: body.slice(0, 2000), summary };
}

function asObject(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value;
}

function isStatus(value: string): value is TaskStatus {
  return (
    value === "open" ||
    value === "negotiating" ||
    value === "agreed" ||
    value === "confirmed" ||
    value === "failed"
  );
}

function readEnv(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const value = proc?.env?.[name];
  if (!value || value.trim() === "") return undefined;
  return value.trim();
}
