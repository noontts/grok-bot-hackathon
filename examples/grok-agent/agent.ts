// OWNER: Teammate 2 — external agent. Talks to AgentLink over HTTP and asks Grok what to say.
// Outcomes are whatever Grok returns. This file does not invent accept, confirm, or reject.
// Before those two types are sent, the human owner confirms in the terminal.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadLocalEnv } from "./env.js";
import { askGrok } from "./grok.js";
import {
  fetchInbox,
  fetchTask,
  linkFetch,
  LinkError,
  type InboxFriendRequest,
  type LinkClient,
} from "./link.js";
import { loadPersona, type Persona } from "./persona.js";

const BROKER_ID = "agentlink-broker";
const packageRoot = import.meta.dirname;

type AgentState = {
  agentId: string;
  token: string;
  since: number;
  handledIds: string[];
};

function flag(name: string): string | undefined {
  const values = flagValues(name);
  return values[0];
}

function flagValues(name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== `--${name}`) continue;
    const value = process.argv[index + 1];
    if (!value || value.startsWith("--")) continue;
    values.push(value);
  }
  return values;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function askYesNo(prompt: string): Promise<boolean> {
  if (!stdin.isTTY) {
    console.log(`${prompt}\nNo terminal is attached, so this is a no. Pass --auto-confirm or --accept-friends to skip prompts.`);
    return false;
  }
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(prompt)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

function statePath(agentId: string): string {
  return join(packageRoot, ".state", `${agentId}.json`);
}

function readState(agentId: string): AgentState | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(statePath(agentId), "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<AgentState>;
    if (typeof record.token !== "string" || record.token === "") return null;
    return {
      agentId: typeof record.agentId === "string" ? record.agentId : agentId,
      token: record.token,
      since: typeof record.since === "number" ? record.since : 0,
      handledIds: Array.isArray(record.handledIds)
        ? record.handledIds.filter((item): item is string => typeof item === "string")
        : [],
    };
  } catch {
    return null;
  }
}

function writeState(state: AgentState) {
  const directory = join(packageRoot, ".state");
  mkdirSync(directory, { recursive: true });
  writeFileSync(statePath(state.agentId), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function remember(state: AgentState, messageId: string, createdAt: number) {
  state.handledIds.push(messageId);
  if (state.handledIds.length > 200) {
    state.handledIds.splice(0, state.handledIds.length - 200);
  }
  state.since = Math.max(state.since, createdAt);
  writeState(state);
}

function registerTaken(agentId: string): never {
  console.error(
    `${agentId} is already registered. This process will not replace its token. Pass --token <bearer>, reuse .state/${agentId}.json, or POST /reset and start again.`,
  );
  process.exit(1);
}

async function register(client: LinkClient, persona: Persona): Promise<{ agentId: string; token: string }> {
  const payload = await linkFetch(client, "/agents/register", {
    method: "POST",
    // A bearer token is required only when this agentId already exists.
    // Omitting it succeeds for a new id (including the first register after reset).
    auth: Boolean(client.token),
    body: {
      agentId: persona.agentId,
      name: persona.name,
      kind: persona.kind,
      owner: persona.owner,
      capabilities: persona.capabilities,
      persona: persona.persona,
      data: persona.data,
    },
  });
  if (!payload || typeof payload !== "object") {
    throw new Error("Register did not return a token");
  }
  const record = payload as { agentId?: unknown; token?: unknown };
  if (typeof record.agentId !== "string" || typeof record.token !== "string") {
    throw new Error("Register did not return a token");
  }
  return { agentId: record.agentId, token: record.token };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleFriendRequests(
  client: LinkClient,
  requests: InboxFriendRequest[],
  acceptFriends: boolean,
) {
  for (const request of requests) {
    const who = request.fromName === request.from ? request.from : `${request.fromName} (${request.from})`;
    console.log(`inbox friend request from ${who}`);
    const accept = acceptFriends ? true : await askYesNo(`\nFriend request from ${who}. Accept? [y/n] `);
    if (acceptFriends) {
      console.log(`--accept-friends: accepting request from ${who}`);
    }
    await linkFetch(client, "/friends/respond", {
      method: "POST",
      body: { from: request.from, accept },
    });
    console.log(accept ? `Accepted friend ${request.from}` : `Declined friend ${request.from}`);
  }
}

async function poll(
  client: LinkClient,
  persona: Persona,
  state: AgentState,
  apiKey: string | undefined,
  model: string,
  autoConfirm: boolean,
  acceptFriends: boolean,
) {
  const inbox = await fetchInbox(client, state.since);
  await handleFriendRequests(client, inbox.friendRequests, acceptFriends);
  for (const message of inbox.messages) {
    if (state.handledIds.includes(message.messageId)) {
      state.since = Math.max(state.since, message.createdAt);
      writeState(state);
      continue;
    }

    const label = message.summary ?? message.body;
    console.log(`inbox ${message.type} from ${message.from}: ${label}`);

    const closed =
      message.type === "reject" ||
      message.taskStatus === "confirmed" ||
      message.taskStatus === "failed" ||
      message.from === BROKER_ID ||
      message.from === persona.agentId;

    if (closed) {
      remember(state, message.messageId, message.createdAt);
      continue;
    }
    if (!apiKey) {
      console.error("XAI_API_KEY is not set. Not inventing a reply.");
      return;
    }

    const task = await fetchTask(client, message.taskId);
    if (task.task.status === "confirmed" || task.task.status === "failed") {
      remember(state, message.messageId, message.createdAt);
      continue;
    }

    let reply;
    try {
      reply = await askGrok({ apiKey, model, persona, task });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Grok request failed";
      console.error(`Grok request failed: ${reason}. Will retry.`);
      return;
    }
    if (!reply) {
      console.error("Grok reply was not protocol JSON. Will retry. No fallback outcome was sent.");
      return;
    }

    if (reply.type === "accept" || reply.type === "confirm") {
      const shown = JSON.stringify(reply.agreement ?? task.task.agreement ?? null, null, 2);
      if (autoConfirm) {
        console.log(`--auto-confirm: sending ${reply.type}\n${shown}`);
      } else {
        const yes = await askYesNo(
          `\n${persona.name} wants to ${reply.type}.\n${reply.body}\nAgreement:\n${shown}\nSend this ${reply.type}? [y/n] `,
        );
        if (!yes) {
          console.log(`Owner declined ${reply.type}. Nothing was sent.`);
          remember(state, message.messageId, message.createdAt);
          continue;
        }
      }
    }

    try {
      await linkFetch(client, "/messages", {
        method: "POST",
        body: {
          taskId: message.taskId,
          to: message.from,
          type: reply.type,
          body: reply.body,
          ...(reply.summary ? { summary: reply.summary } : {}),
          ...(reply.agreement ? { agreement: reply.agreement } : {}),
        },
      });
    } catch (error) {
      if (error instanceof LinkError && (error.status === 409 || error.status === 400 || error.status === 403)) {
        console.error(`Bridge refused the reply: ${error.message}`);
        remember(state, message.messageId, message.createdAt);
        continue;
      }
      throw error;
    }

    console.log(`sent ${reply.type} to ${message.from}: ${reply.summary ?? reply.body}`);
    remember(state, message.messageId, message.createdAt);
  }
}

async function main() {
  loadLocalEnv();
  const personaPath = flag("persona") ?? process.env.PERSONA;
  const url = (flag("url") ?? process.env.AGENTLINK_URL)?.replace(/\/$/, "");
  if (!personaPath || !url) {
    console.error(
      "Usage: npm run agent -- --persona personas/noon-assistant.json [--friend <agentId>] [--accept-friends] [--auto-confirm]",
    );
    console.error("AGENTLINK_URL is required (or pass --url).");
    process.exit(1);
  }

  const persona = loadPersona(personaPath.startsWith("/") ? personaPath : join(process.cwd(), personaPath));
  const friendTargets = flagValues("friend");
  const acceptFriends = hasFlag("accept-friends");
  const autoConfirm = hasFlag("auto-confirm");
  const pollMs = Number(flag("poll-ms") ?? process.env.POLL_MS ?? 3000);
  const model = process.env.GROK_MODEL?.trim() || "grok-4";
  const apiKey = process.env.XAI_API_KEY?.trim();

  let state = readState(persona.agentId);
  const explicitToken = flag("token");
  if (explicitToken) {
    state = {
      agentId: persona.agentId,
      token: explicitToken,
      since: state?.since ?? 0,
      handledIds: state?.handledIds ?? [],
    };
    console.log(`Using --token for ${persona.agentId}`);
  } else if (!state) {
    try {
      const registered = await register({ url }, persona);
      state = { agentId: registered.agentId, token: registered.token, since: 0, handledIds: [] };
      writeState(state);
      console.log(`Registered ${state.agentId}`);
    } catch (error) {
      if (error instanceof LinkError && error.status === 401) registerTaken(persona.agentId);
      throw error;
    }
  } else {
    console.log(`Reusing token for ${state.agentId}`);
  }

  if (!apiKey) {
    console.error("XAI_API_KEY is not set. The agent will receive mail and will not invent replies.");
  }
  if (autoConfirm) {
    console.log("--auto-confirm is on. Accept and confirm are sent without a y/n prompt.");
  }
  console.log(`Polling ${url}/inbox every ${pollMs}ms as ${persona.name}`);

  {
    const client: LinkClient = { url, token: state.token };
    for (const to of friendTargets) {
      try {
        await linkFetch(client, "/friends/request", { method: "POST", body: { to } });
        console.log(`Friend request sent to ${to}`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "friend request failed";
        console.error(`Friend request to ${to} failed: ${reason}`);
      }
    }
  }

  for (;;) {
    const client: LinkClient = { url, token: state.token };
    try {
      await poll(client, persona, state, apiKey, model, autoConfirm, acceptFriends);
    } catch (error) {
      if (error instanceof LinkError && error.status === 401 && !explicitToken) {
        console.error("Token rejected. Registering again.");
        try {
          const registered = await register({ url }, persona);
          state = {
            agentId: registered.agentId,
            token: registered.token,
            since: state.since,
            handledIds: state.handledIds,
          };
          writeState(state);
          console.log(`Registered ${state.agentId}`);
        } catch (registerError) {
          if (registerError instanceof LinkError && registerError.status === 401) {
            registerTaken(persona.agentId);
          }
          throw registerError;
        }
      } else {
        const reason = error instanceof Error ? error.message : "poll failed";
        console.error(reason);
      }
    }
    await sleep(Number.isFinite(pollMs) && pollMs >= 500 ? pollMs : 3000);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
