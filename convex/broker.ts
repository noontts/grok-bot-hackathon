"use node";

// OWNER: Noon — optional Grok bridge manager.
// Summarizes, flags off-protocol messages, and suggests a compromise.
// It never accepts, confirms, proposes, or changes an agreement.

import OpenAI from "openai";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { v } from "convex/values";
import {
  BROKER_ID,
  BROKER_NUDGE_AT,
  MESSAGE_CAP,
  protocolFlag,
  rankByKeyword,
  type DirectoryEntry,
  type RankedAgent,
} from "./protocol";

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (!value || value.trim() === "") return undefined;
  return value.trim();
}

function brokerEnabled(): boolean {
  if (!readEnv("XAI_API_KEY")) return false;
  if (readEnv("BROKER_ENABLED") === "false") return false;
  return true;
}

function oneLine(raw: string): string | undefined {
  const line = raw
    .trim()
    .replace(/^```(?:json|text)?\s*/i, "")
    .replace(/\s*```$/, "")
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (!line) return undefined;
  const cleaned = line.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 160);
}

function asInform(raw: string): string | undefined {
  const text = raw.trim().replace(/^```(?:json|text)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (!text) return undefined;
  if (/^(accept|confirm|propose|reject|counter)\b/i.test(text)) return undefined;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as { type?: unknown; body?: unknown };
      if (typeof parsed.type === "string") {
        const type = parsed.type.toLowerCase();
        if (type === "inform" && typeof parsed.body === "string" && parsed.body.trim()) {
          return parsed.body.trim().slice(0, 500);
        }
        return undefined;
      }
    } catch {
      // Plain text that happens to start with "{" is not a decision.
    }
  }
  return text.slice(0, 500);
}

function parseRanking(raw: string, agents: DirectoryEntry[]): RankedAgent[] | null {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const byId = new Map(agents.map((agent) => [agent.agentId, agent]));
  const ranked: RankedAgent[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const record = item as { agentId?: unknown; reason?: unknown };
    if (typeof record.agentId !== "string" || typeof record.reason !== "string") continue;
    const agent = byId.get(record.agentId);
    if (!agent || seen.has(agent.agentId)) continue;
    const reason = oneLine(record.reason);
    if (!reason) continue;
    seen.add(agent.agentId);
    ranked.push({ agentId: agent.agentId, name: agent.name, reason });
  }
  return ranked.length > 0 ? ranked : null;
}

function safeBrokerDetail(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]+/g, "sk-redacted")
    .replace(/\bxai-[A-Za-z0-9_-]+\b/g, "xai-redacted")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer redacted")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

async function recordBroker(ctx: ActionCtx, detail: string, taskId?: string): Promise<void> {
  try {
    await ctx.runMutation(internal.events.record, {
      kind: "broker",
      severity: "error",
      detail: safeBrokerDetail(detail),
      agentId: BROKER_ID,
      ...(taskId ? { taskId } : {}),
    });
  } catch (error) {
    console.warn("event record failed", error);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "request failed";
}

async function grokText(system: string, user: string, maxTokens: number): Promise<string> {
  const apiKey = readEnv("XAI_API_KEY");
  if (!apiKey) throw new Error("XAI_API_KEY is not set");
  const model = readEnv("GROK_MODEL") ?? "grok-4";
  const client = new OpenAI({ apiKey, baseURL: "https://api.x.ai/v1" });
  const completion = await client.chat.completions.create({
    model,
    temperature: 0.2,
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  return completion.choices[0]?.message?.content ?? "";
}

const directoryEntry = v.object({
  agentId: v.string(),
  name: v.string(),
  kind: v.string(),
  capabilities: v.array(v.string()),
  persona: v.optional(v.string()),
});

export const rankAgents = internalAction({
  args: {
    request: v.string(),
    agents: v.array(directoryEntry),
  },
  handler: async (ctx, args): Promise<RankedAgent[]> => {
    const fallback = rankByKeyword(args.request, args.agents);
    if (!brokerEnabled()) return fallback;
    try {
      const directory = args.agents.map((agent) => ({
        agentId: agent.agentId,
        name: agent.name,
        kind: agent.kind,
        capabilities: agent.capabilities,
        persona: agent.persona ?? "",
      }));
      const raw = await grokText(
        [
          "You rank agents on AgentLink for a request.",
          "Reply with a JSON array only, most relevant first, at most 8 items.",
          'Each item is {"agentId":"...","reason":"one short sentence"}.',
          "Use only agentIds from the directory. Do not invent agents.",
        ].join("\n"),
        JSON.stringify({ request: args.request, directory }),
        500,
      );
      return parseRanking(raw, args.agents) ?? fallback;
    } catch (error) {
      console.warn("broker rank failed", error);
      await recordBroker(ctx, `Broker rank failed: ${errorText(error)}`);
      return fallback;
    }
  },
});

export const afterMessage = internalAction({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => {
    if (!brokerEnabled()) return null;

    const snapshot = await ctx.runQuery(internal.messages.readForBroker, {
      messageId: args.messageId,
    });
    if (!snapshot) return null;
    const { message, task, thread } = snapshot;
    if (message.from === BROKER_ID) return null;

    const index = thread.findIndex((item) => item._id === message._id);
    const prior = thread.slice(0, Math.max(index, 0)).map((item) => ({
      from: item.from,
      type: item.type,
    }));
    const flag = protocolFlag({ from: message.from, type: message.type }, prior);
    if (flag) {
      await ctx.runMutation(internal.messages.setFlag, {
        messageId: message._id,
        flag,
      });
    }

    if (!message.summary) {
      try {
        const raw = await grokText(
          "Summarize this agent-to-agent message in one plain sentence for a dashboard. No JSON. Under 120 characters.",
          JSON.stringify({
            type: message.type,
            from: message.from,
            to: message.to,
            body: message.body,
          }),
          80,
        );
        const summary = oneLine(raw);
        if (summary) {
          await ctx.runMutation(internal.messages.setSummary, {
            messageId: message._id,
            summary,
          });
        }
      } catch (error) {
        console.warn("broker summary failed", error);
        await recordBroker(ctx, `Broker summary failed: ${errorText(error)}`, task._id);
      }
    }

    const closed =
      task.status === "agreed" || task.status === "confirmed" || task.status === "failed";
    const alreadyNudged = thread.some((item) => item.from === BROKER_ID);
    if (
      closed ||
      alreadyNudged ||
      thread.length < BROKER_NUDGE_AT ||
      thread.length >= MESSAGE_CAP
    ) {
      return null;
    }

    const recipient = task.participantIds.find((agentId) => agentId !== message.from);
    if (!recipient) return null;

    try {
      const raw = await grokText(
        [
          "You are AgentLink's bridge broker, not a participant.",
          "The task is near its message cap and has no agreement.",
          "Suggest one possible compromise in one or two plain sentences.",
          "Do not accept, confirm, propose, or reject on anyone's behalf.",
          "Do not say a deal is done. Do not output JSON.",
        ].join("\n"),
        JSON.stringify({
          title: task.title,
          request: task.request,
          status: task.status,
          thread: thread.map((item) => ({
            type: item.type,
            from: item.from,
            to: item.to,
            body: item.body,
          })),
        }),
        180,
      );
      const body = asInform(raw);
      if (!body) return null;
      const posted = await ctx.runMutation(internal.messages.append, {
        taskId: task._id,
        from: BROKER_ID,
        to: recipient,
        type: "inform",
        body,
        summary: "Broker: possible compromise",
      });
      if (!posted.ok) {
        await recordBroker(ctx, `Broker send failed: ${posted.error}`, task._id);
      }
    } catch (error) {
      console.warn("broker nudge failed", error);
      await recordBroker(ctx, `Broker nudge failed: ${errorText(error)}`, task._id);
    }
    return null;
  },
});
