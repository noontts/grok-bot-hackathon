import OpenAI from "openai";
import type { Persona } from "./persona.js";
import type { TaskView } from "./link.js";

const MESSAGE_TYPES = [
  "discover",
  "query",
  "propose",
  "counter",
  "accept",
  "reject",
  "inform",
  "confirm",
] as const;

export type ReplyType = (typeof MESSAGE_TYPES)[number];

export type AgentReply = {
  type: ReplyType;
  body: string;
  summary?: string;
  agreement?: Record<string, unknown>;
};

const TYPE_SET = new Set<string>(MESSAGE_TYPES);

function parseReply(raw: string): AgentReply | null {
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
  if (typeof record.type !== "string" || !TYPE_SET.has(record.type)) return null;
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
      ? (record.agreement as Record<string, unknown>)
      : undefined;

  return {
    type: record.type as ReplyType,
    body: record.body.trim(),
    summary,
    agreement,
  };
}

export async function askGrok(input: {
  apiKey: string;
  model: string;
  persona: Persona;
  task: TaskView;
}): Promise<AgentReply | null> {
  const transcript = input.task.thread
    .map((message) => `[${message.type}] ${message.from} -> ${message.to}: ${message.body}`)
    .join("\n");

  const system = [
    `You are ${input.persona.name}, a ${input.persona.kind} agent speaking only for yourself.`,
    "AgentLink is a bridge. It will not answer for you. Choose the next message yourself.",
    "Use only the persona and the JSON data below. Do not invent calendar slots, tables, or prices.",
    "",
    "Persona:",
    input.persona.persona,
    "",
    "Private data (SIMULATED):",
    JSON.stringify(input.persona.data),
    "",
    "Reply with one JSON object and no markdown:",
    '{"type":"discover|query|propose|counter|accept|reject|inform|confirm","body":"...","summary":"...","agreement":{}}',
    "summary is one short line. Include agreement only when type is accept or confirm.",
    "Suggested agreement keys: venue, date, time, partySize, priceThb, notes.",
    "Accept only an offer that fits this data. Confirm only after terms you can keep have been accepted.",
    "Your confirm counts only for you. The task stays agreed until every participant has confirmed.",
    "If nothing fits, counter with a concrete alternative from the data, or reject.",
  ].join("\n");

  const user = [
    `Task: ${input.task.task.title}`,
    `Request: ${input.task.task.request}`,
    `Status: ${input.task.task.status}`,
    `Participants: ${input.task.task.participantIds.join(", ")}`,
    `Agreement: ${input.task.task.agreement ? JSON.stringify(input.task.task.agreement) : "none"}`,
    `Already confirmed: ${
      input.task.task.confirmations.length > 0
        ? input.task.task.confirmations.map((item) => item.agentId).join(", ")
        : "nobody"
    }`,
    "",
    "Thread, oldest first:",
    transcript || "(empty)",
    "",
    `You are ${input.persona.agentId}. Reply with JSON only.`,
  ].join("\n");

  const client = new OpenAI({ apiKey: input.apiKey, baseURL: "https://api.x.ai/v1" });
  const completion = await client.chat.completions.create({
    model: input.model,
    temperature: 0.4,
    max_tokens: 400,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  const content = completion.choices[0]?.message?.content ?? "";
  return parseReply(content);
}
