// OWNER: Noon — Convex network layer (HTTP ingress).
// TODO: Noon — authenticate POST /tasks before the deployment is public.

import { httpRouter } from "convex/server";
import { api } from "./_generated/api";
import { httpAction } from "./_generated/server";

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

export default http;
