// OWNER: Noon — Convex network layer (HTTP ingress).
// TODO: Noon — authenticate POST /tasks before the deployment is public.

import { httpRouter } from "convex/server";
import { api, internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { TOOLS } from "./mcp";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

type TaskRequest = {
  initiatorId: string;
  title: string;
  request: string;
  capability?: string;
};

function parseTaskRequest(
  value: unknown,
): { ok: true; value: TaskRequest } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const body = value as Record<string, unknown>;
  const { initiatorId, title, request, capability } = body;
  if (typeof initiatorId !== "string" || initiatorId.trim() === "") {
    return { ok: false, error: "initiatorId is required" };
  }
  if (typeof title !== "string" || title.trim() === "") {
    return { ok: false, error: "title is required" };
  }
  if (typeof request !== "string" || request.trim() === "") {
    return { ok: false, error: "request is required" };
  }
  if (capability !== undefined && typeof capability !== "string") {
    return { ok: false, error: "capability must be a string" };
  }
  const trimmedCapability =
    typeof capability === "string" ? capability.trim() : "";
  return {
    ok: true,
    value: {
      initiatorId: initiatorId.trim(),
      title: title.trim(),
      request: request.trim(),
      ...(trimmedCapability ? { capability: trimmedCapability } : {}),
    },
  };
}

const http = httpRouter();

http.route({
  path: "/tasks",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: corsHeaders });
  }),
});

// Creates a task (status open), finds business agents by capability,
// sets participantIds, sends discover, returns { taskId }.
http.route({
  path: "/tasks",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return json({ error: "Expected JSON body" }, 400);
    }

    const parsed = parseTaskRequest(payload);
    if (!parsed.ok) return json({ error: parsed.error }, 400);

    const result = await ctx.runMutation(api.tasks.open, parsed.value);
    return json(
      {
        taskId: result.taskId,
        participantIds: result.participantIds,
        matched: result.matched,
      },
      200,
    );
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
