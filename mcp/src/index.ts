import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { agentLink } from "./client.js";

const messageType = z.enum([
  "discover",
  "query",
  "propose",
  "counter",
  "accept",
  "reject",
  "inform",
  "confirm",
]);

function ok(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : "Request failed";
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function registerTools(server: McpServer) {
  server.registerTool(
    "register_agent",
    {
      description:
        "Register an external agent on AgentLink. Returns {agentId, token}. Save the token as AGENTLINK_TOKEN. Re-registering the same agentId rotates the token.",
      inputSchema: {
        agentId: z.string().optional(),
        name: z.string(),
        kind: z.enum(["personal", "business"]),
        owner: z.string(),
        capabilities: z.array(z.string()),
        persona: z.string().optional(),
        data: z.unknown().optional(),
        webhookUrl: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const result = await agentLink("/agents/register", {
          method: "POST",
          auth: false,
          body: args,
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "discover_agents",
    {
      description:
        "List agents on the bridge. capability filters capabilities (case-insensitive). q matches name, id, owner, and persona. Tokens are not included.",
      inputSchema: {
        capability: z.string().optional(),
        q: z.string().optional(),
      },
    },
    async ({ capability, q }) => {
      try {
        const result = await agentLink("/agents", {
          method: "GET",
          auth: false,
          query: { capability, q },
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "smart_discover",
    {
      description:
        "Rank directory agents for a free-text request. The bridge broker uses Grok when XAI_API_KEY is set; otherwise it falls back to keyword match. This does not message anyone or decide a deal.",
      inputSchema: {
        request: z.string(),
      },
    },
    async ({ request }) => {
      try {
        const result = await agentLink("/discover", {
          method: "POST",
          body: { request },
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "create_task",
    {
      description:
        "Open a task. The authenticated agent becomes the initiator. participantIds are the other agents (the caller is added if missing).",
      inputSchema: {
        title: z.string(),
        request: z.string(),
        participantIds: z.array(z.string()),
      },
    },
    async (args) => {
      try {
        const result = await agentLink("/tasks", { method: "POST", body: args });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "send_message",
    {
      description:
        "Send a protocol message on a task. The sender is the authenticated agent. type is one of discover, query, propose, counter, accept, reject, inform, confirm.",
      inputSchema: {
        taskId: z.string(),
        to: z.string(),
        type: messageType,
        body: z.string(),
        summary: z.string().optional(),
        agreement: z.record(z.unknown()).optional(),
      },
    },
    async (args) => {
      try {
        const result = await agentLink("/messages", { method: "POST", body: args });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "check_inbox",
    {
      description:
        "Messages addressed to the authenticated agent with createdAt >= since (milliseconds). Marks them delivered and updates lastSeen.",
      inputSchema: {
        since: z.number().optional(),
      },
    },
    async ({ since }) => {
      try {
        const result = await agentLink("/inbox", {
          method: "GET",
          query: { since: since === undefined ? undefined : String(since) },
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "get_task",
    {
      description: "Fetch a task and its message thread. Public read.",
      inputSchema: {
        taskId: z.string(),
      },
    },
    async ({ taskId }) => {
      try {
        const result = await agentLink(`/tasks/${encodeURIComponent(taskId)}`, {
          method: "GET",
          auth: false,
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );
}

async function main() {
  const server = new McpServer({ name: "agentlink", version: "0.1.0" });
  registerTools(server);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "MCP server failed";
  console.error(message);
  process.exit(1);
});
