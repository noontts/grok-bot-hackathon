// OWNER: Noon — HTTP API for external agents.
// Hackathon auth: Authorization: Bearer <token returned by POST /agents/register>.
// The token is a random string stored on the agent row. It is not a production secret.

import { httpRouter } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { httpAction } from "./_generated/server";
import { noteEvent, type EventSeverity } from "./events";
import { MONITOR_HTML } from "./monitor";
import { BROKER_ID, isMessageType } from "./protocol";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, X-Reset-Secret, X-AgentLink-Client",
  "Access-Control-Max-Age": "86400",
};

const AGENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function empty(): Response {
  return new Response(null, { status: 204, headers: corsHeaders });
}

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (!value || value.trim() === "") return undefined;
  return value.trim();
}

function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function requiredString(
  body: Record<string, unknown>,
  key: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, error: `${key} is required` };
  }
  return { ok: true, value: value.trim() };
}

function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

type EventHint = { agentId?: string; taskId?: string };

function classifyRejection(
  status: number,
  error: string,
): { kind: string; severity: EventSeverity } | null {
  if (error.startsWith("Message cap")) return { kind: "turn_cap", severity: "error" };
  if (status === 401) return { kind: "auth", severity: "error" };
  if (error.startsWith("Unknown agent")) return { kind: "unknown_recipient", severity: "warn" };
  if (error === "Sender is not a participant" || error === "Recipient is not a participant") {
    return { kind: "not_participant", severity: "warn" };
  }
  if (status === 403 && error.includes("not an accepted friend")) {
    return { kind: "friend_gate", severity: "warn" };
  }
  if (status === 400) return { kind: "bad_payload", severity: "warn" };
  return null;
}

function registeredVia(request: Request): "http" | "mcp" {
  const header = request.headers.get("X-AgentLink-Client");
  if (header && header.trim().toLowerCase() === "mcp") return "mcp";
  return "http";
}

// Records the rejection, then returns the same JSON the route returned before events existed.
async function reject(
  ctx: ActionCtx,
  request: Request,
  status: number,
  error: string,
  extra?: EventHint,
): Promise<Response> {
  const classified = classifyRejection(status, error);
  if (classified) {
    const path = new URL(request.url).pathname;
    await noteEvent(ctx, {
      kind: classified.kind,
      severity: classified.severity,
      detail: `${error} (${request.method} ${path})`,
      ...(extra?.agentId ? { agentId: extra.agentId } : {}),
      ...(extra?.taskId ? { taskId: extra.taskId } : {}),
    });
  }
  return json({ error }, status);
}

async function readJson(
  ctx: ActionCtx,
  request: Request,
  extra?: EventHint,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return { ok: false, response: await reject(ctx, request, 400, "Expected JSON body", extra) };
  }
  if (!isRecord(payload)) {
    return { ok: false, response: await reject(ctx, request, 400, "Body must be a JSON object", extra) };
  }
  return { ok: true, value: payload };
}

async function optionalAgent(ctx: ActionCtx, request: Request) {
  const token = bearer(request);
  if (!token) return { agent: null } as const;
  const agent = await ctx.runQuery(internal.agents.getByToken, { token });
  if (!agent) {
    return { error: await reject(ctx, request, 401, "Invalid token") } as const;
  }
  await ctx.runMutation(internal.agents.touch, { agentId: agent.agentId });
  return { agent } as const;
}

async function requireAgent(ctx: ActionCtx, request: Request) {
  const token = bearer(request);
  if (!token) {
    return { error: await reject(ctx, request, 401, "Missing bearer token") } as const;
  }
  const agent = await ctx.runQuery(internal.agents.getByToken, { token });
  if (!agent) {
    return { error: await reject(ctx, request, 401, "Invalid token") } as const;
  }
  await ctx.runMutation(internal.agents.touch, { agentId: agent.agentId });
  return { agent } as const;
}

const http = httpRouter();

function options(path: string) {
  http.route({
    path,
    method: "OPTIONS",
    handler: httpAction(async () => empty()),
  });
}

options("/agents/register");
options("/agents");
options("/tasks");
options("/messages");
options("/inbox");
options("/discover");
options("/friends");
options("/friends/request");
options("/friends/respond");
options("/reset");
options("/monitor");
options("/monitor/data");
options("/events");

http.route({
  pathPrefix: "/tasks/",
  method: "OPTIONS",
  handler: httpAction(async () => empty()),
});

http.route({
  path: "/agents/register",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const parsed = await readJson(ctx, request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;

    const name = requiredString(body, "name");
    if (!name.ok) return reject(ctx, request, 400, name.error);
    const owner = requiredString(body, "owner");
    if (!owner.ok) return reject(ctx, request, 400, owner.error);
    const kind = body.kind;
    if (kind !== "personal" && kind !== "business") {
      return reject(ctx, request, 400, "kind must be personal or business");
    }
    if (!Array.isArray(body.capabilities) || body.capabilities.some((item) => typeof item !== "string")) {
      return reject(ctx, request, 400, "capabilities must be an array of strings");
    }
    const capabilities = body.capabilities.map((item) => item.trim()).filter(Boolean);

    let agentId: string | undefined;
    if (body.agentId !== undefined) {
      if (typeof body.agentId !== "string" || !AGENT_ID_PATTERN.test(body.agentId.trim())) {
        return reject(ctx, request, 400, "agentId must be 1-64 letters, numbers, _ or -");
      }
      agentId = body.agentId.trim();
      if (agentId === BROKER_ID) {
        return reject(ctx, request, 400, "agentId is reserved");
      }
    }

    let persona: string | undefined;
    if (body.persona !== undefined) {
      if (typeof body.persona !== "string") return reject(ctx, request, 400, "persona must be a string");
      persona = body.persona;
    }

    let isPublic: boolean | undefined;
    if (body.public !== undefined) {
      if (typeof body.public !== "boolean") {
        return reject(ctx, request, 400, "public must be a boolean");
      }
      isPublic = body.public;
    }

    let webhookUrl: string | undefined;
    if (body.webhookUrl !== undefined) {
      if (typeof body.webhookUrl !== "string") {
        return reject(ctx, request, 400, "webhookUrl must be a string");
      }
      const trimmed = body.webhookUrl.trim();
      if (trimmed !== "" && !httpUrl(trimmed)) {
        return reject(ctx, request, 400, "webhookUrl must be an http(s) URL");
      }
      webhookUrl = trimmed;
    }

    let webhookSecret: string | undefined;
    if (body.webhookSecret !== undefined) {
      if (typeof body.webhookSecret !== "string" || body.webhookSecret.trim() === "") {
        return reject(ctx, request, 400, "webhookSecret must be a non-empty string");
      }
      webhookSecret = body.webhookSecret;
    }

    // agentIds are public and this route is otherwise unauthenticated.
    // Returning or rotating the token for an existing id would let anyone
    // who knows the id take over that agent's webhook.
    if (agentId) {
      const existing = await ctx.runQuery(internal.agents.getInternal, { agentId });
      if (existing) {
        const token = bearer(request);
        if (!token) {
          return reject(ctx, request, 401, "Missing bearer token", { agentId });
        }
        const authed = await ctx.runQuery(internal.agents.getByToken, { token });
        if (!authed || authed.agentId !== agentId) {
          return reject(ctx, request, 401, "Invalid token", { agentId });
        }
      }
    }

    const registered = await ctx.runMutation(internal.agents.register, {
      ...(agentId ? { agentId } : {}),
      name: name.value,
      kind,
      owner: owner.value,
      capabilities,
      ...(persona !== undefined ? { persona } : {}),
      ...(body.data !== undefined ? { data: body.data } : {}),
      ...(webhookUrl !== undefined ? { webhookUrl } : {}),
      ...(webhookSecret !== undefined ? { webhookSecret } : {}),
      ...(isPublic !== undefined ? { public: isPublic } : {}),
      via: registeredVia(request),
    });
    return json(registered, 200);
  }),
});

http.route({
  path: "/agents",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const capability = url.searchParams.get("capability") ?? undefined;
    const q = url.searchParams.get("q") ?? undefined;
    const auth = await optionalAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const filter = {
      ...(capability ? { capability } : {}),
      ...(q ? { q } : {}),
    };
    const agents = auth.agent
      ? await ctx.runQuery(internal.agents.listVisible, { viewerId: auth.agent.agentId, ...filter })
      : await ctx.runQuery(api.agents.directory, filter);
    return json(agents, 200);
  }),
});

http.route({
  path: "/tasks",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const title = requiredString(parsed.value, "title");
    if (!title.ok) return reject(ctx, request, 400, title.error, who);
    const taskRequest = requiredString(parsed.value, "request");
    if (!taskRequest.ok) return reject(ctx, request, 400, taskRequest.error, who);
    const participantIds = parsed.value.participantIds;
    if (
      !Array.isArray(participantIds) ||
      participantIds.length === 0 ||
      participantIds.some((item) => typeof item !== "string" || item.trim() === "")
    ) {
      return reject(ctx, request, 400, "participantIds must be a non-empty array of strings", who);
    }

    const created = await ctx.runMutation(internal.tasks.createFor, {
      title: title.value,
      request: taskRequest.value,
      initiatorId: auth.agent.agentId,
      participantIds: participantIds.map((item) => item.trim()),
    });
    if (!created.ok) return reject(ctx, request, created.httpStatus, created.error, who);
    return json({ taskId: created.taskId, participantIds: created.participantIds }, 200);
  }),
});

http.route({
  path: "/messages",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const taskId = requiredString(body, "taskId");
    if (!taskId.ok) return reject(ctx, request, 400, taskId.error, who);
    const to = requiredString(body, "to");
    if (!to.ok) return reject(ctx, request, 400, to.error, who);
    const type = requiredString(body, "type");
    if (!type.ok) return reject(ctx, request, 400, type.error, who);
    if (!isMessageType(type.value)) {
      return reject(ctx, request, 400, "type must be one of the 8 protocol types", who);
    }
    const text = requiredString(body, "body");
    if (!text.ok) return reject(ctx, request, 400, text.error, who);

    let summary: string | undefined;
    if (body.summary !== undefined && body.summary !== null) {
      if (typeof body.summary !== "string") {
        return reject(ctx, request, 400, "summary must be a string", who);
      }
      if (body.summary.trim() !== "") summary = body.summary.trim();
    }

    let agreement: unknown;
    if (body.agreement !== undefined && body.agreement !== null) {
      if (!isRecord(body.agreement)) {
        return reject(ctx, request, 400, "agreement must be a JSON object", who);
      }
      agreement = body.agreement;
    }

    try {
      const result = await ctx.runMutation(internal.messages.append, {
        taskId: taskId.value as Id<"tasks">,
        from: auth.agent.agentId,
        to: to.value,
        type: type.value,
        body: text.value,
        ...(summary ? { summary } : {}),
        ...(agreement !== undefined ? { agreement } : {}),
      });
      if (!result.ok) {
        return reject(ctx, request, result.httpStatus, result.error, {
          agentId: auth.agent.agentId,
          taskId: taskId.value,
        });
      }
      return json({ messageId: result.messageId, status: result.status }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid taskId";
      return reject(ctx, request, 400, message, { agentId: auth.agent.agentId, taskId: taskId.value });
    }
  }),
});

http.route({
  path: "/inbox",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const url = new URL(request.url);
    const sinceParam = url.searchParams.get("since");
    let since: number | undefined;
    if (sinceParam !== null && sinceParam !== "") {
      const parsed = Number(sinceParam);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return reject(ctx, request, 400, "since must be a timestamp in milliseconds", {
          agentId: auth.agent.agentId,
        });
      }
      since = parsed;
    }
    const messages = await ctx.runMutation(internal.messages.takeInbox, {
      agentId: auth.agent.agentId,
      ...(since !== undefined ? { since } : {}),
    });
    const friendRequests = await ctx.runQuery(internal.friends.pendingIncoming, {
      agentId: auth.agent.agentId,
    });
    return json({ messages, friendRequests }, 200);
  }),
});

http.route({
  pathPrefix: "/tasks/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/\/tasks\/([^/]+)\/?$/);
    const taskId = match?.[1] ? decodeURIComponent(match[1]) : "";
    if (!taskId) return reject(ctx, request, 400, "task id is required");
    const loaded = await ctx.runQuery(internal.tasks.load, { taskId });
    if (!loaded) return json({ error: "Task not found" }, 404);
    return json(loaded, 200);
  }),
});

http.route({
  path: "/discover",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const taskRequest = requiredString(parsed.value, "request");
    if (!taskRequest.ok) return reject(ctx, request, 400, taskRequest.error, who);

    const agents = await ctx.runQuery(internal.agents.listVisible, {
      viewerId: auth.agent.agentId,
    });
    const directory = agents
      .filter((agent) => agent.agentId !== auth.agent.agentId)
      .map((agent) => ({
        agentId: agent.agentId,
        name: agent.name,
        kind: agent.kind,
        capabilities: agent.capabilities,
        persona: agent.persona.slice(0, 400),
      }));
    const ranked = await ctx.runAction(internal.broker.rankAgents, {
      request: taskRequest.value,
      agents: directory,
    });
    return json(ranked, 200);
  }),
});

http.route({
  path: "/friends/request",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const to = requiredString(parsed.value, "to");
    if (!to.ok) return reject(ctx, request, 400, to.error, who);
    const result = await ctx.runMutation(internal.friends.request, {
      fromAgentId: auth.agent.agentId,
      toAgentId: to.value,
    });
    if (!result.ok) return reject(ctx, request, result.httpStatus, result.error, who);
    return json(result.friendship, 200);
  }),
});

http.route({
  path: "/friends/respond",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const from = requiredString(parsed.value, "from");
    if (!from.ok) return reject(ctx, request, 400, from.error, who);
    if (typeof parsed.value.accept !== "boolean") {
      return reject(ctx, request, 400, "accept must be a boolean", who);
    }
    const result = await ctx.runMutation(internal.friends.respond, {
      agentId: auth.agent.agentId,
      fromAgentId: from.value,
      accept: parsed.value.accept,
    });
    if (!result.ok) return reject(ctx, request, result.httpStatus, result.error, who);
    return json(result.friendship, 200);
  }),
});

http.route({
  path: "/friends",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const friends = await ctx.runQuery(internal.friends.listFor, {
      agentId: auth.agent.agentId,
    });
    return json(friends, 200);
  }),
});

http.route({
  path: "/reset",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = readEnv("RESET_SECRET");
    if (!secret) return json({ error: "RESET_SECRET is not configured" }, 404);
    const provided = request.headers.get("X-Reset-Secret") ?? "";
    if (provided !== secret) return reject(ctx, request, 401, "Invalid reset secret");
    const counts = await ctx.runMutation(internal.reset.wipe, {});
    return json({ ok: true, ...counts }, 200);
  }),
});

http.route({
  path: "/monitor",
  method: "GET",
  handler: httpAction(async () => {
    return new Response(MONITOR_HTML, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }),
});

http.route({
  path: "/monitor/data",
  method: "GET",
  handler: httpAction(async (ctx) => {
    const payload = await ctx.runQuery(internal.monitor.snapshot, {});
    const response = json(payload, 200);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
});

http.route({
  path: "/events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const who = { agentId: auth.agent.agentId };
    const parsed = await readJson(ctx, request, who);
    if (!parsed.ok) return parsed.response;
    const kind = requiredString(parsed.value, "kind");
    if (!kind.ok) return reject(ctx, request, 400, kind.error, who);
    const detail = requiredString(parsed.value, "detail");
    if (!detail.ok) return reject(ctx, request, 400, detail.error, who);
    let taskId: string | undefined;
    if (parsed.value.taskId !== undefined && parsed.value.taskId !== null) {
      if (typeof parsed.value.taskId !== "string" || parsed.value.taskId.trim() === "") {
        return reject(ctx, request, 400, "taskId must be a string", who);
      }
      taskId = parsed.value.taskId.trim();
    }
    try {
      const recorded = await ctx.runMutation(internal.events.record, {
        kind: kind.value,
        severity: "error",
        detail: detail.value,
        agentId: auth.agent.agentId,
        ...(taskId ? { taskId } : {}),
      });
      if (!recorded.ok) return json({ error: "Could not record event" }, 500);
    } catch (error) {
      console.warn("agent event record failed", error);
      return json({ error: "Could not record event" }, 500);
    }
    return json({ ok: true }, 200);
  }),
});

export default http;
