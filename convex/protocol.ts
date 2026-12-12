// OWNER: Noon — message status rules for the bridge.
// Pure helpers. Convex stores and routes messages; it does not decide for agents.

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

export const TASK_STATUSES = [
  "open",
  "negotiating",
  "agreed",
  "confirmed",
  "failed",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const MESSAGE_CAP = 30;
export const BROKER_NUDGE_AT = 24;
export const BROKER_ID = "agentlink-broker";

const MESSAGE_TYPE_SET = new Set<string>(MESSAGE_TYPES);

export function isMessageType(value: string): value is MessageType {
  return MESSAGE_TYPE_SET.has(value);
}

export function isClosed(status: TaskStatus): boolean {
  return status === "confirmed" || status === "failed";
}

export type ThreadMessage = {
  from: string;
  type: MessageType;
};

export type TransitionResult = {
  status: TaskStatus;
  storeAgreement: boolean;
};

function offerFromOtherParty(
  prior: ThreadMessage[],
  from: string,
): ThreadMessage | undefined {
  return [...prior].reverse().find(
    (message) =>
      (message.type === "propose" || message.type === "counter") &&
      message.from !== from,
  );
}

export function applyTransition(input: {
  status: TaskStatus;
  type: MessageType;
  from: string;
  prior: ThreadMessage[];
  agreementProvided: boolean;
}): TransitionResult {
  const { type, from, prior, agreementProvided } = input;
  const status = input.status;

  if (type === "propose" || type === "counter") {
    return {
      status: status === "open" ? "negotiating" : status,
      storeAgreement: false,
    };
  }

  if (type === "accept") {
    if (offerFromOtherParty(prior, from)) {
      return { status: "agreed", storeAgreement: agreementProvided };
    }
    return { status, storeAgreement: false };
  }

  if (type === "confirm") {
    if (status === "agreed") {
      return { status: "confirmed", storeAgreement: agreementProvided };
    }
    return { status, storeAgreement: false };
  }

  if (type === "reject") {
    return { status: "failed", storeAgreement: false };
  }

  return { status, storeAgreement: false };
}

export function replayStatus(prior: ThreadMessage[]): TaskStatus {
  let status: TaskStatus = "open";
  for (let index = 0; index < prior.length; index += 1) {
    const message = prior[index];
    if (!message) continue;
    status = applyTransition({
      status,
      type: message.type,
      from: message.from,
      prior: prior.slice(0, index),
      agreementProvided: false,
    }).status;
  }
  return status;
}

export function protocolFlag(
  message: ThreadMessage,
  prior: ThreadMessage[],
): string | undefined {
  const before = replayStatus(prior);
  const after = applyTransition({
    status: before,
    type: message.type,
    from: message.from,
    prior,
    agreementProvided: false,
  }).status;

  if (message.type === "accept" && after !== "agreed") {
    return "accept with no prior proposal from the other party";
  }
  if (message.type === "confirm" && before !== "agreed") {
    return "confirm before the task was agreed";
  }
  return undefined;
}

export type DirectoryEntry = {
  agentId: string;
  name: string;
  kind: string;
  capabilities: string[];
  persona?: string;
};

export type RankedAgent = {
  agentId: string;
  name: string;
  reason: string;
};

export function rankByKeyword(
  request: string,
  agents: DirectoryEntry[],
): RankedAgent[] {
  const words = request
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);
  const scored = agents.map((agent) => {
    const capabilities = agent.capabilities.map((item) => item.toLowerCase());
    const haystack = [agent.name, agent.kind, agent.agentId, agent.persona ?? "", ...capabilities]
      .join(" ")
      .toLowerCase();
    const matched: string[] = [];
    let score = 0;
    for (const word of words) {
      const capabilityHit = capabilities.some(
        (capability) => capability.includes(word) || word.includes(capability),
      );
      if (capabilityHit) {
        score += 3;
        matched.push(word);
      } else if (haystack.includes(word)) {
        score += 1;
        matched.push(word);
      }
    }
    return { agent, score, matched };
  });
  const hits = scored.filter((item) => item.score > 0);
  const chosen = (hits.length > 0 ? hits : scored)
    .slice()
    .sort((left, right) => right.score - left.score)
    .slice(0, 8);
  return chosen.map((item) => ({
    agentId: item.agent.agentId,
    name: item.agent.name,
    reason:
      item.score > 0
        ? `Keyword match: ${[...new Set(item.matched)].slice(0, 4).join(", ")}`
        : "No keyword match; directory order",
  }));
}
