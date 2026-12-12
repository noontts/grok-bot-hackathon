// Happy-path only. Two scripted TEST agents, no Grok, unique ids per run.
// Node 22+: npm run test:e2e

import { readFileSync } from "node:fs";

type Json = Record<string, unknown>;

const agreement = {
  venue: "TEST Restaurant",
  date: "2026-12-12",
  time: "19:00",
  partySize: 2,
  priceThb: 640,
  notes: "Happy-path e2e",
};

function isRecord(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readDotEnvValue(name: string): string | undefined {
  try {
    const text = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      if (trimmed.slice(0, eq).trim() !== name) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      return value || undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const baseUrl = (
  process.env.AGENTLINK_URL?.trim() ||
  process.env.VITE_CONVEX_SITE_URL?.trim() ||
  readDotEnvValue("VITE_CONVEX_SITE_URL") ||
  "http://127.0.0.1:3211"
).replace(/\/$/, "");

const resetSecret = process.env.RESET_SECRET?.trim() || "";

function fail(message: string): never {
  throw new Error(message);
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message);
}

async function request(
  path: string,
  init: {
    method: "GET" | "POST";
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
    expectStatus?: number;
  },
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...init.headers,
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.token) headers.Authorization = `Bearer ${init.token}`;

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`Cannot reach ${baseUrl}${path}: ${message}`);
  }

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  const expectStatus = init.expectStatus ?? 200;
  if (response.status !== expectStatus) {
    fail(`${init.method} ${path} returned ${response.status}, expected ${expectStatus}: ${JSON.stringify(body)}`);
  }
  return body;
}

function asRecord(value: unknown, label: string): Json {
  if (!isRecord(value)) fail(`${label} was not a JSON object: ${JSON.stringify(value)}`);
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(`${label} was not a string`);
  return value;
}

type Agent = {
  agentId: string;
  token: string;
};

async function register(input: {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  capabilities: string[];
}): Promise<Agent> {
  const body = asRecord(
    await request("/agents/register", {
      method: "POST",
      body: {
        agentId: input.agentId,
        name: input.name,
        kind: input.kind,
        owner: "e2e",
        capabilities: input.capabilities,
        persona: "TEST agent driven by e2e/happy-path.test.ts. Not demo data.",
      },
    }),
    "register",
  );
  const agentId = asString(body.agentId, "register.agentId");
  const token = asString(body.token, "register.token");
  expect(agentId === input.agentId, `register returned ${agentId}, expected ${input.agentId}`);
  return { agentId, token };
}

type TaskView = {
  status: string;
  agreement: unknown;
  thread: Array<{ type: string; from: string; to: string; body: string }>;
};

async function loadTask(taskId: string): Promise<TaskView> {
  const body = asRecord(await request(`/tasks/${encodeURIComponent(taskId)}`, { method: "GET" }), "task");
  const task = asRecord(body.task, "task.task");
  if (!Array.isArray(body.thread)) fail(`task.thread was not an array: ${JSON.stringify(body.thread)}`);
  const thread = body.thread.map((item, index) => {
    const message = asRecord(item, `thread[${index}]`);
    return {
      type: asString(message.type, `thread[${index}].type`),
      from: asString(message.from, `thread[${index}].from`),
      to: asString(message.to, `thread[${index}].to`),
      body: asString(message.body, `thread[${index}].body`),
    };
  });
  return {
    status: asString(task.status, "task.status"),
    agreement: task.agreement ?? null,
    thread,
  };
}

async function expectStatus(taskId: string, status: string): Promise<void> {
  const task = await loadTask(taskId);
  expect(task.status === status, `task status is ${task.status}, expected ${status}`);
}

type InboxMessage = {
  type: string;
  from: string;
  to: string;
  body: string;
  taskId: string;
};

async function inbox(token: string): Promise<InboxMessage[]> {
  const body = asRecord(await request("/inbox", { method: "GET", token }), "inbox");
  if (!Array.isArray(body.messages)) fail(`inbox.messages was not an array: ${JSON.stringify(body.messages)}`);
  return body.messages.map((item, index) => {
    const message = asRecord(item, `inbox[${index}]`);
    return {
      type: asString(message.type, `inbox[${index}].type`),
      from: asString(message.from, `inbox[${index}].from`),
      to: asString(message.to, `inbox[${index}].to`),
      body: asString(message.body, `inbox[${index}].body`),
      taskId: asString(message.taskId, `inbox[${index}].taskId`),
    };
  });
}

function expectInboxHas(
  messages: InboxMessage[],
  expected: { type: string; from: string; body: string; taskId: string },
  who: string,
): void {
  const found = messages.some(
    (message) =>
      message.type === expected.type &&
      message.from === expected.from &&
      message.body === expected.body &&
      message.taskId === expected.taskId,
  );
  expect(
    found,
    `${who} inbox missing ${expected.type} from ${expected.from}. Saw ${messages.map((message) => message.type).join(", ") || "(empty)"}`,
  );
}

async function send(
  token: string,
  input: {
    taskId: string;
    to: string;
    type: string;
    body: string;
    summary: string;
    agreement?: Json;
  },
): Promise<string> {
  const body = asRecord(
    await request("/messages", {
      method: "POST",
      token,
      body: input,
    }),
    "message",
  );
  const status = asString(body.status, "message.status");
  asString(body.messageId, "message.messageId");
  return status;
}

function sameAgreement(actual: unknown): boolean {
  if (!isRecord(actual)) return false;
  const keys = Object.keys(agreement);
  if (Object.keys(actual).length !== keys.length) return false;
  return keys.every((key) => actual[key] === agreement[key as keyof typeof agreement]);
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`FAIL  ${name}`);
    console.log(`      ${message}`);
    console.log("\nHappy path failed.");
    process.exit(1);
  }
}

const suffix = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
const personalId = `test-personal-${suffix}`;
const restaurantId = `test-restaurant-${suffix}`;

const discoverBody = "TEST: table for 2 on 2026-12-12 around 19:00. Thai food. Budget 800 THB.";
const queryBody = "TEST: do you have a table for 2 tonight at 19:00, and what is the price?";
const proposeBody = "TEST: one table at 19:00 on 2026-12-12 for 2. 320 THB per person.";
const acceptBody = "TEST: accepted. Table for 2 at 19:00, 640 THB.";
const confirmBody = "TEST: booking confirmed.";

async function main(): Promise<void> {
  console.log("AgentLink happy path");
  console.log(`URL: ${baseUrl}`);
  console.log(`TEST personal:   ${personalId}`);
  console.log(`TEST restaurant: ${restaurantId}`);
  console.log("");

  let personal: Agent | undefined;
  let restaurant: Agent | undefined;
  let taskId = "";

  await step(resetSecret ? "POST /reset" : "reset skipped (RESET_SECRET unset)", async () => {
    if (!resetSecret) return;
    const body = asRecord(
      await request("/reset", {
        method: "POST",
        headers: { "X-Reset-Secret": resetSecret },
      }),
      "reset",
    );
    expect(body.ok === true, `reset did not return ok: ${JSON.stringify(body)}`);
  });

  await step("register TEST personal agent", async () => {
    personal = await register({
      agentId: personalId,
      name: "TEST personal",
      kind: "personal",
      capabilities: ["calendar", "dining"],
    });
  });

  await step("register TEST restaurant agent", async () => {
    restaurant = await register({
      agentId: restaurantId,
      name: "TEST restaurant",
      kind: "business",
      capabilities: ["reservations", "dining", "thai"],
    });
  });

  await step("GET /agents shows both", async () => {
    const body = await request("/agents", { method: "GET" });
    if (!Array.isArray(body)) fail(`GET /agents was not an array: ${JSON.stringify(body)}`);
    const ids = new Map<string, Json>();
    for (const item of body) {
      const agent = asRecord(item, "agent");
      ids.set(asString(agent.agentId, "agent.agentId"), agent);
    }
    const personalRow = ids.get(personalId);
    const restaurantRow = ids.get(restaurantId);
    expect(personalRow, `directory missing ${personalId}`);
    expect(restaurantRow, `directory missing ${restaurantId}`);
    expect(personalRow.kind === "personal", `personal kind is ${String(personalRow.kind)}`);
    expect(restaurantRow.kind === "business", `restaurant kind is ${String(restaurantRow.kind)}`);
    expect(personalRow.name === "TEST personal", `personal name is ${String(personalRow.name)}`);
    expect(restaurantRow.name === "TEST restaurant", `restaurant name is ${String(restaurantRow.name)}`);
  });

  await step("personal POST /tasks (open)", async () => {
    expect(personal, "personal agent was not registered");
    const body = asRecord(
      await request("/tasks", {
        method: "POST",
        token: personal.token,
        body: {
          title: "TEST dinner",
          request: discoverBody,
          participantIds: [restaurantId],
        },
      }),
      "create task",
    );
    taskId = asString(body.taskId, "taskId");
    if (!Array.isArray(body.participantIds)) fail("participantIds was not an array");
    const participants = body.participantIds.filter((item): item is string => typeof item === "string");
    expect(participants.includes(personalId), `participants missing personal: ${participants.join(", ")}`);
    expect(participants.includes(restaurantId), `participants missing restaurant: ${participants.join(", ")}`);
    await expectStatus(taskId, "open");
  });

  await step("personal discover (open)", async () => {
    expect(personal, "personal agent was not registered");
    const status = await send(personal.token, {
      taskId,
      to: restaurantId,
      type: "discover",
      body: discoverBody,
      summary: "TEST discover dinner",
    });
    expect(status === "open", `discover response status is ${status}, expected open`);
    await expectStatus(taskId, "open");
  });

  await step("restaurant inbox has discover", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const messages = await inbox(restaurant.token);
    expectInboxHas(
      messages,
      { type: "discover", from: personalId, body: discoverBody, taskId },
      "restaurant",
    );
  });

  await step("personal query (open)", async () => {
    expect(personal, "personal agent was not registered");
    const status = await send(personal.token, {
      taskId,
      to: restaurantId,
      type: "query",
      body: queryBody,
      summary: "TEST ask availability",
    });
    expect(status === "open", `query response status is ${status}, expected open`);
    await expectStatus(taskId, "open");
  });

  await step("restaurant inbox has query", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const messages = await inbox(restaurant.token);
    expectInboxHas(messages, { type: "query", from: personalId, body: queryBody, taskId }, "restaurant");
  });

  await step("restaurant propose (negotiating)", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const status = await send(restaurant.token, {
      taskId,
      to: personalId,
      type: "propose",
      body: proposeBody,
      summary: "TEST offer 19:00 for 2",
    });
    expect(status === "negotiating", `propose response status is ${status}, expected negotiating`);
    await expectStatus(taskId, "negotiating");
  });

  await step("personal inbox has propose", async () => {
    expect(personal, "personal agent was not registered");
    const messages = await inbox(personal.token);
    expectInboxHas(
      messages,
      { type: "propose", from: restaurantId, body: proposeBody, taskId },
      "personal",
    );
  });

  await step("personal accept with agreement (agreed)", async () => {
    expect(personal, "personal agent was not registered");
    const status = await send(personal.token, {
      taskId,
      to: restaurantId,
      type: "accept",
      body: acceptBody,
      summary: "TEST accept 19:00",
      agreement,
    });
    expect(status === "agreed", `accept response status is ${status}, expected agreed`);
    const task = await loadTask(taskId);
    expect(task.status === "agreed", `task status is ${task.status}, expected agreed`);
    expect(sameAgreement(task.agreement), `agreement is ${JSON.stringify(task.agreement)}`);
  });

  await step("restaurant inbox has accept", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const messages = await inbox(restaurant.token);
    expectInboxHas(messages, { type: "accept", from: personalId, body: acceptBody, taskId }, "restaurant");
  });

  await step("restaurant confirm (confirmed)", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const status = await send(restaurant.token, {
      taskId,
      to: personalId,
      type: "confirm",
      body: confirmBody,
      summary: "TEST confirm booking",
    });
    expect(status === "confirmed", `confirm response status is ${status}, expected confirmed`);
    await expectStatus(taskId, "confirmed");
  });

  await step("personal inbox has confirm", async () => {
    expect(personal, "personal agent was not registered");
    const messages = await inbox(personal.token);
    expectInboxHas(
      messages,
      { type: "confirm", from: restaurantId, body: confirmBody, taskId },
      "personal",
    );
  });

  await step("GET /tasks/:id confirmed, agreement stored, thread in order", async () => {
    const task = await loadTask(taskId);
    expect(task.status === "confirmed", `task status is ${task.status}, expected confirmed`);
    expect(sameAgreement(task.agreement), `agreement is ${JSON.stringify(task.agreement)}`);
    const expected = [
      { type: "discover", from: personalId, to: restaurantId, body: discoverBody },
      { type: "query", from: personalId, to: restaurantId, body: queryBody },
      { type: "propose", from: restaurantId, to: personalId, body: proposeBody },
      { type: "accept", from: personalId, to: restaurantId, body: acceptBody },
      { type: "confirm", from: restaurantId, to: personalId, body: confirmBody },
    ];
    const actual = task.thread.map((message) => `${message.type} ${message.from} -> ${message.to}`);
    expect(
      task.thread.length === expected.length,
      `thread has ${task.thread.length} messages, expected ${expected.length}: ${actual.join(" | ")}`,
    );
    for (let index = 0; index < expected.length; index += 1) {
      const want = expected[index];
      const got = task.thread[index];
      expect(want && got, `missing thread message ${index}`);
      if (!want || !got) continue;
      expect(
        got.type === want.type && got.from === want.from && got.to === want.to && got.body === want.body,
        `thread[${index}] is ${got.type} ${got.from} -> ${got.to}, expected ${want.type} ${want.from} -> ${want.to}`,
      );
    }
  });

  console.log("");
  console.log(`Task ${taskId} confirmed.`);
  console.log("All steps passed.");
}

await main();
