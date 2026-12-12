// OWNER: Teammate 2 — open a demo task from the personal agent to the restaurant.
// The text below is the human's request, not an agent decision.
// Accept, counter, confirm, and reject come from the two running agents via Grok.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadLocalEnv } from "./env.js";
import { linkFetch } from "./link.js";
import { loadPersona } from "./persona.js";

const packageRoot = import.meta.dirname;

const TASK_REQUEST =
  "Table for 2 tonight (2026-12-12) around 19:00. Thai food. Budget 800 THB for the party.";

function readToken(agentId: string): string | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(packageRoot, ".state", `${agentId}.json`), "utf8"),
    );
    if (!parsed || typeof parsed !== "object") return null;
    const token = (parsed as { token?: unknown }).token;
    return typeof token === "string" && token !== "" ? token : null;
  } catch {
    return null;
  }
}

async function main() {
  loadLocalEnv();
  const url = process.env.AGENTLINK_URL?.trim().replace(/\/$/, "");
  if (!url) {
    console.error("Set AGENTLINK_URL to the Convex site URL.");
    process.exit(1);
  }

  const personal = loadPersona(join(packageRoot, "personas/noon-assistant.json"));
  const restaurant = loadPersona(join(packageRoot, "personas/restaurant.json"));
  const token = readToken(personal.agentId);
  const restaurantReady = readToken(restaurant.agentId);
  if (!token || !restaurantReady) {
    console.error("Start both agents so they register, then run kickoff again.");
    console.error("  npm run agent -- --persona personas/noon-assistant.json");
    console.error("  npm run agent -- --persona personas/restaurant.json");
    process.exit(1);
  }

  const client = { url, token };
  const created = await linkFetch(client, "/tasks", {
    method: "POST",
    body: {
      title: "Dinner tonight",
      request: TASK_REQUEST,
      participantIds: [personal.agentId, restaurant.agentId],
    },
  });
  if (!created || typeof created !== "object" || typeof (created as { taskId?: unknown }).taskId !== "string") {
    throw new Error("Create task did not return taskId");
  }
  const taskId = (created as { taskId: string }).taskId;

  const sent = await linkFetch(client, "/messages", {
    method: "POST",
    body: {
      taskId,
      to: restaurant.agentId,
      type: "discover",
      body: TASK_REQUEST,
      summary: "Dinner tonight",
    },
  });
  const messageId =
    sent && typeof sent === "object" && typeof (sent as { messageId?: unknown }).messageId === "string"
      ? (sent as { messageId: string }).messageId
      : "";

  console.log(`Opened ${taskId}`);
  console.log(`Discover ${messageId} from ${personal.agentId} to ${restaurant.agentId}`);
  console.log("The restaurant agent will ask Grok for the next message.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
