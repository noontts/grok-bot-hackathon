// OWNER: Noon — HTTP API for external agents.
// Hackathon auth: Authorization: Bearer <token returned by POST /agents/register>.
// The token is a random string stored on the agent row. It is not a production secret.

import { httpRouter } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { httpAction } from "./_generated/server";
import { TOOLS } from "./mcp";
import { BROKER_ID, isMessageType } from "./protocol";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, X-Reset-Secret",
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

async function readJson(
  request: Request,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return { ok: false, response: json({ error: "Expected JSON body" }, 400) };
  }
  if (!isRecord(payload)) {
    return { ok: false, response: json({ error: "Body must be a JSON object" }, 400) };
  }
  return { ok: true, value: payload };
}

async function requireAgent(ctx: ActionCtx, request: Request) {
  const token = bearer(request);
  if (!token) {
    return { error: json({ error: "Missing bearer token" }, 401) } as const;
  }
  const agent = await ctx.runQuery(internal.agents.getByToken, { token });
  if (!agent) {
    return { error: json({ error: "Invalid token" }, 401) } as const;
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
options("/reset");

http.route({
  pathPrefix: "/tasks/",
  method: "OPTIONS",
  handler: httpAction(async () => empty()),
});

http.route({
  path: "/agents/register",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const parsed = await readJson(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;

    const name = requiredString(body, "name");
    if (!name.ok) return json({ error: name.error }, 400);
    const owner = requiredString(body, "owner");
    if (!owner.ok) return json({ error: owner.error }, 400);
    const kind = body.kind;
    if (kind !== "personal" && kind !== "business") {
      return json({ error: "kind must be personal or business" }, 400);
    }
    if (!Array.isArray(body.capabilities) || body.capabilities.some((item) => typeof item !== "string")) {
      return json({ error: "capabilities must be an array of strings" }, 400);
    }
    const capabilities = body.capabilities.map((item) => item.trim()).filter(Boolean);

    let agentId: string | undefined;
    if (body.agentId !== undefined) {
      if (typeof body.agentId !== "string" || !AGENT_ID_PATTERN.test(body.agentId.trim())) {
        return json({ error: "agentId must be 1-64 letters, numbers, _ or -" }, 400);
      }
      agentId = body.agentId.trim();
      if (agentId === BROKER_ID) {
        return json({ error: "agentId is reserved" }, 400);
      }
    }

    let persona: string | undefined;
    if (body.persona !== undefined) {
      if (typeof body.persona !== "string") return json({ error: "persona must be a string" }, 400);
      persona = body.persona;
    }

    let webhookSecret: string | undefined;
    if (body.webhookSecret !== undefined) {
      if (typeof body.webhookSecret !== "string") {
        return json({ error: "webhookSecret must be a string" }, 400);
      }
      webhookSecret = body.webhookSecret;
    }

    let webhookUrl: string | undefined;
    if (body.webhookUrl !== undefined) {
      if (typeof body.webhookUrl !== "string") {
        return json({ error: "webhookUrl must be a string" }, 400);
      }
      const trimmed = body.webhookUrl.trim();
      if (trimmed !== "" && !httpUrl(trimmed)) {
        return json({ error: "webhookUrl must be an http(s) URL" }, 400);
      }
      webhookUrl = trimmed;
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
    const agents = await ctx.runQuery(api.agents.directory, {
      ...(capability ? { capability } : {}),
      ...(q ? { q } : {}),
    });
    return json(agents, 200);
  }),
});

http.route({
  path: "/tasks",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const parsed = await readJson(request);
    if (!parsed.ok) return parsed.response;
    const title = requiredString(parsed.value, "title");
    if (!title.ok) return json({ error: title.error }, 400);
    const taskRequest = requiredString(parsed.value, "request");
    if (!taskRequest.ok) return json({ error: taskRequest.error }, 400);
    const participantIds = parsed.value.participantIds;
    if (
      !Array.isArray(participantIds) ||
      participantIds.length === 0 ||
      participantIds.some((item) => typeof item !== "string" || item.trim() === "")
    ) {
      return json({ error: "participantIds must be a non-empty array of strings" }, 400);
    }

    const created = await ctx.runMutation(internal.tasks.createFor, {
      title: title.value,
      request: taskRequest.value,
      initiatorId: auth.agent.agentId,
      participantIds: participantIds.map((item) => item.trim()),
    });
    if (!created.ok) return json({ error: created.error }, created.httpStatus);
    return json({ taskId: created.taskId, participantIds: created.participantIds }, 200);
  }),
});

http.route({
  path: "/messages",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await requireAgent(ctx, request);
    if ("error" in auth && auth.error) return auth.error;
    const parsed = await readJson(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const taskId = requiredString(body, "taskId");
    if (!taskId.ok) return json({ error: taskId.error }, 400);
    const to = requiredString(body, "to");
    if (!to.ok) return json({ error: to.error }, 400);
    const type = requiredString(body, "type");
    if (!type.ok) return json({ error: type.error }, 400);
    if (!isMessageType(type.value)) {
      return json({ error: "type must be one of the 8 protocol types" }, 400);
    }
    const text = requiredString(body, "body");
    if (!text.ok) return json({ error: text.error }, 400);

    let summary: string | undefined;
    if (body.summary !== undefined && body.summary !== null) {
      if (typeof body.summary !== "string") return json({ error: "summary must be a string" }, 400);
      if (body.summary.trim() !== "") summary = body.summary.trim();
    }

    let agreement: unknown;
    if (body.agreement !== undefined && body.agreement !== null) {
      if (!isRecord(body.agreement)) {
        return json({ error: "agreement must be a JSON object" }, 400);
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
      if (!result.ok) return json({ error: result.error }, result.httpStatus);
      return json({ messageId: result.messageId, status: result.status }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid taskId";
      return json({ error: message }, 400);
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
        return json({ error: "since must be a timestamp in milliseconds" }, 400);
      }
      since = parsed;
    }
    const messages = await ctx.runMutation(internal.messages.takeInbox, {
      agentId: auth.agent.agentId,
      ...(since !== undefined ? { since } : {}),
    });
    return json({ messages }, 200);
  }),
});

http.route({
  pathPrefix: "/tasks/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/\/tasks\/([^/]+)\/?$/);
    const taskId = match?.[1] ? decodeURIComponent(match[1]) : "";
    if (!taskId) return json({ error: "task id is required" }, 400);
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
    const parsed = await readJson(request);
    if (!parsed.ok) return parsed.response;
    const taskRequest = requiredString(parsed.value, "request");
    if (!taskRequest.ok) return json({ error: taskRequest.error }, 400);

    const agents = await ctx.runQuery(api.agents.directory, {});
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
  path: "/reset",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = readEnv("RESET_SECRET");
    if (!secret) return json({ error: "RESET_SECRET is not configured" }, 404);
    const provided = request.headers.get("X-Reset-Secret") ?? "";
    if (provided !== secret) return json({ error: "Invalid reset secret" }, 401);
    const counts = await ctx.runMutation(internal.reset.wipe, {});
    return json({ ok: true, ...counts }, 200);
  }),
});

const mcpHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function mcpJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: mcpHeaders });
}

function rpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

http.route({
  path: "/mcp",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: mcpHeaders })),
});

http.route({
  path: "/mcp",
  method: "GET",
  handler: httpAction(async () => mcpJson(rpcError(null, -32000, "Use POST /mcp with a JSON-RPC body."), 405)),
});

http.route({
  path: "/mcp",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return mcpJson(rpcError(null, -32700, "Parse error"), 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mcpJson(rpcError(null, -32600, "Invalid request"), 400);
    }
    const message = body as Record<string, unknown>;
    const method = typeof message.method === "string" ? message.method : "";
    const id = message.id as string | number | null | undefined;
    const hasId = id !== undefined && id !== null;
    if (!hasId && method.startsWith("notifications/")) {
      return new Response(null, { status: 202, headers: mcpHeaders });
    }
    if (message.jsonrpc !== "2.0" || !method) {
      return mcpJson(rpcError(hasId ? (id ?? null) : null, -32600, "Invalid request"), 400);
    }
    if (method === "ping") return mcpJson(rpcResult(id ?? null, {}));
    if (method === "initialize") {
      const params = asRecord(message.params);
      const protocolVersion =
        typeof params.protocolVersion === "string" && params.protocolVersion
          ? params.protocolVersion
          : "2025-03-26";
      return mcpJson(
        rpcResult(id ?? null, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "AgentLink", version: "0.1.0" },
        }),
      );
    }
    if (method === "tools/list") return mcpJson(rpcResult(id ?? null, { tools: TOOLS }));
    if (method === "tools/call") {
      const params = asRecord(message.params);
      const name = typeof params.name === "string" ? params.name : "";
      const toolArgs = asRecord(params.arguments);
      const header = request.headers.get("Authorization") ?? request.headers.get("authorization");
      const bearer = header?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
      const token = bearer ?? (typeof toolArgs.token === "string" ? toolArgs.token : undefined);
      const agentIdHint = typeof toolArgs.agentId === "string" ? toolArgs.agentId : undefined;
      if (!name) {
        return mcpJson(
          rpcResult(id ?? null, {
            content: [{ type: "text", text: JSON.stringify({ error: "Missing tool name" }) }],
            isError: true,
          }),
        );
      }
      try {
        const dispatched = await ctx.runAction(internal.mcp.dispatch, {
          name,
          arguments: params.arguments ?? {},
          ...(token ? { token } : {}),
          ...(agentIdHint ? { agentIdHint } : {}),
        });
        return mcpJson(
          rpcResult(id ?? null, {
            content: [{ type: "text", text: dispatched.text }],
            isError: dispatched.isError,
          }),
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Tool call failed";
        return mcpJson(rpcError(id ?? null, -32603, reason), 500);
      }
    }
    return mcpJson(rpcError(id ?? null, -32601, `Method not found: ${method}`), 404);
  }),
});

export default http;

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
