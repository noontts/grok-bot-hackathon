// Happy-path only. Two personal TEST agents plus a public restaurant. No Grok.
// Node 22+: npm run test:e2e

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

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

function containsSecret(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => containsSecret(item));
  if (!isRecord(value)) return false;
  if ("token" in value || "webhookUrl" in value || "webhookSecret" in value) return true;
  return Object.values(value).some((item) => containsSecret(item));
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
  webhookUrl?: string;
  webhookSecret?: string;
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
        ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
        ...(input.webhookSecret ? { webhookSecret: input.webhookSecret } : {}),
      },
    }),
    "register",
  );
  if (input.webhookSecret) {
    expect(!("webhookSecret" in body), "register response included webhookSecret");
    expect(!JSON.stringify(body).includes(input.webhookSecret), "register response leaked webhookSecret");
  }
  const agentId = asString(body.agentId, "register.agentId");
  const token = asString(body.token, "register.token");
  expect(agentId === input.agentId, `register returned ${agentId}, expected ${input.agentId}`);
  return { agentId, token };
}

type TaskView = {
  status: string;
  agreement: unknown;
  confirmations: Array<{ agentId: string; at: number }>;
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
  if (!Array.isArray(task.confirmations)) {
    fail(`task.confirmations was not an array: ${JSON.stringify(task.confirmations)}`);
  }
  const confirmations = task.confirmations.map((item, index) => {
    const row = asRecord(item, `confirmations[${index}]`);
    const at = row.at;
    if (typeof at !== "number") fail(`confirmations[${index}].at was not a number`);
    return { agentId: asString(row.agentId, `confirmations[${index}].agentId`), at };
  });
  return {
    status: asString(task.status, "task.status"),
    agreement: task.agreement ?? null,
    confirmations,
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

type FriendRequestNotice = {
  from: string;
  fromName: string;
  createdAt: number;
};

async function readInbox(token: string): Promise<Json> {
  return asRecord(await request("/inbox", { method: "GET", token }), "inbox");
}

async function inbox(token: string): Promise<InboxMessage[]> {
  const body = await readInbox(token);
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

async function incomingFriendRequests(token: string): Promise<FriendRequestNotice[]> {
  const body = await readInbox(token);
  if (!Array.isArray(body.friendRequests)) {
    fail(`inbox.friendRequests was not an array: ${JSON.stringify(body.friendRequests)}`);
  }
  return body.friendRequests.map((item, index) => {
    const row = asRecord(item, `friendRequests[${index}]`);
    const createdAt = row.createdAt;
    if (typeof createdAt !== "number") fail(`friendRequests[${index}].createdAt was not a number`);
    return {
      from: asString(row.from, `friendRequests[${index}].from`),
      fromName: asString(row.fromName, `friendRequests[${index}].fromName`),
      createdAt,
    };
  });
}

const webhookHits: Json[] = [];
const webhookCaptures: Array<{ rawBody: string; headers: IncomingHttpHeaders }> = [];
let webhookServer: Server | undefined;
let webhookUrl = "";

async function startWebhook(): Promise<void> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = { raw };
        }
      }
      if (isRecord(body)) {
        webhookHits.push(body);
        webhookCaptures.push({ rawBody: raw, headers: req.headers });
      }
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") fail("webhook listener has no port");
  webhookServer = server;
  webhookUrl = `http://127.0.0.1:${address.port}/hook`;
}

function stopWebhook(): void {
  webhookServer?.closeAllConnections();
  webhookServer?.close();
  webhookServer = undefined;
}

function webhookCount(predicate: (hit: Json) => boolean): number {
  return webhookHits.filter(predicate).length;
}

async function waitForWebhooks(
  predicate: (hit: Json) => boolean,
  count: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (webhookCount(predicate) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  fail(
    `timed out waiting for ${count} ${label} webhook(s); saw ${webhookCount(predicate)}: ${JSON.stringify(webhookHits)}`,
  );
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return typeof value === "string" ? value : undefined;
}

function hmacHex(secret: string, rawBody: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

function expectWebhook(hit: Json, event: string, secret?: string): void {
  const capture = webhookCaptures[webhookHits.indexOf(hit)];
  expect(capture, "missing raw webhook capture");
  if (!capture) return;
  expect(capture.rawBody === JSON.stringify(hit), "webhook body was not a single JSON serialization");
  const eventHeader = headerValue(capture.headers, "x-agentlink-event");
  expect(eventHeader === event, `X-AgentLink-Event is ${String(eventHeader)}, expected ${event}`);
  const signature = headerValue(capture.headers, "x-agentlink-signature");
  const hub = headerValue(capture.headers, "x-hub-signature-256");
  if (!secret) {
    expect(signature === undefined, "unsigned webhook included X-AgentLink-Signature");
    expect(hub === undefined, "unsigned webhook included X-Hub-Signature-256");
    return;
  }
  const hex = hmacHex(secret, capture.rawBody);
  expect(signature === hex, `X-AgentLink-Signature ${String(signature)} does not match HMAC of the raw body`);
  expect(hub === `sha256=${hex}`, `X-Hub-Signature-256 ${String(hub)} does not match sha256=${hex}`);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
const personalId = `test-personal-a-${suffix}`;
const friendId = `test-personal-b-${suffix}`;
const restaurantId = `test-restaurant-${suffix}`;
const hookBusinessId = `test-hook-biz-${suffix}`;
const hookPersonalId = `test-hook-pal-${suffix}`;
const webhookSecret = `whsec-${suffix}`;

const discoverBody = "TEST: table for 2 on 2026-12-12 around 19:00. Thai food. Budget 800 THB.";
const queryBody = "TEST: do you have a table for 2 tonight at 19:00, and what is the price?";
const proposeBody = "TEST: one table at 19:00 on 2026-12-12 for 2. 320 THB per person.";
const acceptBody = "TEST: accepted. Table for 2 at 19:00, 640 THB.";
const confirmBody = "TEST: personal confirms the booking.";
const restaurantConfirmBody = "TEST: restaurant confirms the booking.";

function confirmerIds(task: TaskView): string[] {
  return task.confirmations.map((item) => item.agentId);
}

function agentIds(body: unknown): Map<string, Json> {
  if (!Array.isArray(body)) fail(`agent list was not an array: ${JSON.stringify(body)}`);
  const ids = new Map<string, Json>();
  for (const item of body) {
    const agent = asRecord(item, "agent");
    ids.set(asString(agent.agentId, "agent.agentId"), agent);
  }
  return ids;
}

async function main(): Promise<void> {
  console.log("AgentLink happy path");
  console.log(`URL: ${baseUrl}`);
  console.log(`TEST personal A: ${personalId}`);
  console.log(`TEST personal B: ${friendId}`);
  console.log(`TEST restaurant: ${restaurantId}`);
  console.log("");

  await step("webhook listener", async () => {
    await startWebhook();
    expect(webhookUrl.startsWith("http://127.0.0.1:"), `webhook url is ${webhookUrl}`);
    console.log(`      ${webhookUrl}`);
  });

  let personal: Agent | undefined;
  let friend: Agent | undefined;
  let restaurant: Agent | undefined;
  let hookBusiness: Agent | undefined;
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

  await step("register TEST personal A", async () => {
    personal = await register({
      agentId: personalId,
      name: "TEST personal A",
      kind: "personal",
      capabilities: ["calendar", "dining"],
      webhookUrl,
    });
  });

  await step("register TEST personal B", async () => {
    friend = await register({
      agentId: friendId,
      name: "TEST personal B",
      kind: "personal",
      capabilities: ["calendar"],
      webhookUrl,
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

  await step("unauthenticated GET /agents is public only", async () => {
    const ids = agentIds(await request("/agents", { method: "GET" }));
    expect(!ids.has(personalId), "public directory included personal A");
    expect(!ids.has(friendId), "public directory included personal B");
    const restaurantRow = ids.get(restaurantId);
    expect(restaurantRow, `public directory missing ${restaurantId}`);
    expect(restaurantRow.public === true, `restaurant public is ${String(restaurantRow.public)}`);
    expect(restaurantRow.kind === "business", `restaurant kind is ${String(restaurantRow.kind)}`);
  });

  await step("A -> B task is 403 before friendship", async () => {
    expect(personal, "personal A was not registered");
    const body = asRecord(
      await request("/tasks", {
        method: "POST",
        token: personal.token,
        expectStatus: 403,
        body: {
          title: "TEST blocked",
          request: "TEST: personal agents are not friends yet",
          participantIds: [friendId],
        },
      }),
      "forbidden task",
    );
    const error = asString(body.error, "forbidden.error");
    expect(error.includes("not an accepted friend"), `403 error was: ${error}`);
  });

  await step("A requests B, B accepts", async () => {
    expect(personal && friend, "both personal agents were not registered");
    const requested = asRecord(
      await request("/friends/request", {
        method: "POST",
        token: personal.token,
        body: { to: friendId },
      }),
      "friend request",
    );
    expect(requested.status === "pending", `request status is ${String(requested.status)}`);
    expect(requested.fromAgentId === personalId, "request from is not A");
    expect(requested.toAgentId === friendId, "request to is not B");

    const again = asRecord(
      await request("/friends/request", {
        method: "POST",
        token: personal.token,
        body: { to: friendId },
      }),
      "duplicate friend request",
    );
    expect(again.status === "pending", `duplicate request status is ${String(again.status)}`);

    const isRequest = (hit: Json) =>
      hit.type === "friend_request" && hit.from === personalId && hit.to === friendId;
    await waitForWebhooks(isRequest, 1, "friend_request");
    const requestHit = webhookHits.find(isRequest);
    expect(requestHit, "friend_request webhook missing");
    expect(requestHit?.fromName === "TEST personal A", `friend_request fromName is ${String(requestHit?.fromName)}`);
    if (requestHit) expectWebhook(requestHit, "friend_request");
    expect(typeof requestHit?.createdAt === "number", "friend_request createdAt was not a number");
    await pause(2000);
    expect(webhookCount(isRequest) === 1, `duplicate request sent ${webhookCount(isRequest)} webhooks`);

    const pendingInbox = await incomingFriendRequests(friend.token);
    const fromA = pendingInbox.filter((row) => row.from === personalId);
    expect(
      fromA.length === 1 && fromA[0]?.fromName === "TEST personal A",
      `B inbox friend requests: ${JSON.stringify(pendingInbox)}`,
    );
    await inbox(friend.token);

    const before = asRecord(await request("/friends", { method: "GET", token: friend.token }), "B friends");
    if (!Array.isArray(before.incoming)) fail("incoming was not an array");
    const incoming = before.incoming.map((item) => asRecord(item, "incoming"));
    expect(
      incoming.some((row) => row.fromAgentId === personalId && row.status === "pending"),
      `B incoming missing A: ${JSON.stringify(before.incoming)}`,
    );

    const stillBlocked = asRecord(
      await request("/tasks", {
        method: "POST",
        token: personal.token,
        expectStatus: 403,
        body: {
          title: "TEST still blocked",
          request: "TEST: pending is not accepted",
          participantIds: [friendId],
        },
      }),
      "pending forbidden",
    );
    expect(
      asString(stillBlocked.error, "pending.error").includes("not an accepted friend"),
      `pending 403 was: ${JSON.stringify(stillBlocked)}`,
    );

    const accepted = asRecord(
      await request("/friends/respond", {
        method: "POST",
        token: friend.token,
        body: { from: personalId, accept: true },
      }),
      "friend accept",
    );
    expect(accepted.status === "accepted", `respond status is ${String(accepted.status)}`);

    const cleared = await incomingFriendRequests(friend.token);
    expect(
      !cleared.some((row) => row.from === personalId),
      `B inbox still has A's request: ${JSON.stringify(cleared)}`,
    );

    const isResponse = (hit: Json) =>
      hit.type === "friend_response" &&
      hit.from === friendId &&
      hit.to === personalId &&
      hit.accepted === true;
    await waitForWebhooks(isResponse, 1, "friend_response");
    const responseHit = webhookHits.find(isResponse);
    expect(responseHit, "friend_response webhook missing");
    expect(typeof responseHit?.respondedAt === "number", "friend_response respondedAt was not a number");
    if (responseHit) expectWebhook(responseHit, "friend_response");

    const againAccept = asRecord(
      await request("/friends/respond", {
        method: "POST",
        token: friend.token,
        body: { from: personalId, accept: true },
      }),
      "duplicate friend accept",
    );
    expect(againAccept.status === "accepted", `duplicate respond status is ${String(againAccept.status)}`);
    await pause(2000);
    expect(webhookCount(isResponse) === 1, `duplicate respond sent ${webhookCount(isResponse)} webhooks`);

    const listed = asRecord(await request("/friends", { method: "GET", token: personal.token }), "A friends");
    if (!Array.isArray(listed.accepted)) fail("accepted was not an array");
    const rows = listed.accepted.map((item) => asRecord(item, "accepted"));
    expect(
      rows.some((row) => row.fromAgentId === personalId && row.toAgentId === friendId && row.status === "accepted"),
      `A accepted friends missing B: ${JSON.stringify(listed.accepted)}`,
    );
  });

  await step("A -> B task works after friendship", async () => {
    expect(personal, "personal A was not registered");
    const created = asRecord(
      await request("/tasks", {
        method: "POST",
        token: personal.token,
        body: {
          title: "TEST friends",
          request: "TEST: hello between friends",
          participantIds: [friendId],
        },
      }),
      "friend task",
    );
    const friendTaskId = asString(created.taskId, "friend taskId");
    const status = await send(personal.token, {
      taskId: friendTaskId,
      to: friendId,
      type: "discover",
      body: "TEST: hello between friends",
      summary: "TEST friend discover",
    });
    expect(status === "open", `friend discover status is ${status}, expected open`);
    expect(friend, "personal B was not registered");
    const messages = await inbox(friend.token);
    expectInboxHas(
      messages,
      { type: "discover", from: personalId, body: "TEST: hello between friends", taskId: friendTaskId },
      "personal B",
    );
  });

  await step("authenticated directory is friends plus public agents", async () => {
    expect(personal, "personal A was not registered");
    const ids = agentIds(await request("/agents", { method: "GET", token: personal.token }));
    const friendRow = ids.get(friendId);
    const restaurantRow = ids.get(restaurantId);
    expect(friendRow, `authenticated directory missing friend ${friendId}`);
    expect(restaurantRow, `authenticated directory missing ${restaurantId}`);
    expect(friendRow.public === false, `personal B public is ${String(friendRow.public)}`);
    expect(restaurantRow.public === true, `restaurant public is ${String(restaurantRow.public)}`);
    expect(!ids.has(personalId), "authenticated directory included the caller");
    const ranked = await request("/discover", {
      method: "POST",
      token: personal.token,
      body: { request: "Thai restaurant table for two tonight" },
    });
    if (!Array.isArray(ranked)) fail(`discover was not an array: ${JSON.stringify(ranked)}`);
    const rankedIds = ranked.map((item) => asString(asRecord(item, "ranked").agentId, "ranked.agentId"));
    expect(rankedIds.includes(restaurantId), `discover missing restaurant: ${rankedIds.join(", ")}`);
    expect(!rankedIds.includes(personalId), `discover included the caller: ${rankedIds.join(", ")}`);
    for (const id of rankedIds) {
      const row = ids.get(id);
      expect(row, `discover returned ${id}, who is not in the authenticated directory`);
    }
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

  await step("A confirm stays agreed", async () => {
    expect(personal, "personal A was not registered");
    const status = await send(personal.token, {
      taskId,
      to: restaurantId,
      type: "confirm",
      body: confirmBody,
      summary: "TEST personal confirm",
    });
    expect(status === "agreed", `first confirm status is ${status}, expected agreed`);
    const task = await loadTask(taskId);
    expect(task.status === "agreed", `task status is ${task.status}, expected agreed`);
    expect(
      confirmerIds(task).join(",") === personalId,
      `confirmations are ${confirmerIds(task).join(",")}, expected ${personalId}`,
    );
  });

  await step("duplicate confirm from A is idempotent", async () => {
    expect(personal, "personal A was not registered");
    const status = await send(personal.token, {
      taskId,
      to: restaurantId,
      type: "confirm",
      body: confirmBody,
      summary: "TEST personal confirm again",
    });
    expect(status === "agreed", `duplicate confirm status is ${status}, expected agreed`);
    const task = await loadTask(taskId);
    expect(
      confirmerIds(task).join(",") === personalId,
      `duplicate stored extra confirmations: ${confirmerIds(task).join(",")}`,
    );
  });

  await step("restaurant confirm (confirmed)", async () => {
    expect(restaurant, "restaurant agent was not registered");
    const status = await send(restaurant.token, {
      taskId,
      to: personalId,
      type: "confirm",
      body: restaurantConfirmBody,
      summary: "TEST restaurant confirm",
    });
    expect(status === "confirmed", `restaurant confirm status is ${status}, expected confirmed`);
    const task = await loadTask(taskId);
    expect(task.status === "confirmed", `task status is ${task.status}, expected confirmed`);
    expect(
      confirmerIds(task).join(",") === `${personalId},${restaurantId}`,
      `confirmations are ${confirmerIds(task).join(",")}`,
    );
  });

  await step("personal inbox has confirm", async () => {
    expect(personal, "personal agent was not registered");
    const messages = await inbox(personal.token);
    expectInboxHas(
      messages,
      { type: "confirm", from: restaurantId, body: restaurantConfirmBody, taskId },
      "personal",
    );
  });

  await step("GET /tasks/:id confirmed, agreement stored, thread in order", async () => {
    const task = await loadTask(taskId);
    expect(task.status === "confirmed", `task status is ${task.status}, expected confirmed`);
    expect(sameAgreement(task.agreement), `agreement is ${JSON.stringify(task.agreement)}`);
    expect(
      confirmerIds(task).join(",") === `${personalId},${restaurantId}`,
      `confirmations are ${JSON.stringify(task.confirmations)}`,
    );
    const expected = [
      { type: "discover", from: personalId, to: restaurantId, body: discoverBody },
      { type: "query", from: personalId, to: restaurantId, body: queryBody },
      { type: "propose", from: restaurantId, to: personalId, body: proposeBody },
      { type: "accept", from: personalId, to: restaurantId, body: acceptBody },
      { type: "confirm", from: personalId, to: restaurantId, body: confirmBody },
      { type: "confirm", from: personalId, to: restaurantId, body: confirmBody },
      { type: "confirm", from: restaurantId, to: personalId, body: restaurantConfirmBody },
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

  await step("unsigned message webhook has no signature headers", async () => {
    expect(personal, "personal A was not registered");
    hookBusiness = await register({
      agentId: hookBusinessId,
      name: "TEST hook business",
      kind: "business",
      capabilities: ["dining"],
      webhookUrl,
    });
    const created = asRecord(
      await request("/tasks", {
        method: "POST",
        token: personal.token,
        body: {
          title: "TEST webhook",
          request: "TEST unsigned webhook delivery.",
          participantIds: [hookBusinessId],
        },
      }),
      "hook task",
    );
    const hookTaskId = asString(created.taskId, "hook taskId");
    await send(personal.token, {
      taskId: hookTaskId,
      to: hookBusinessId,
      type: "inform",
      body: "TEST unsigned webhook delivery.",
      summary: "TEST unsigned webhook",
    });
    const isUnsigned = (hit: Json) =>
      hit.type === "inform" && hit.to === hookBusinessId && hit.body === "TEST unsigned webhook delivery.";
    await waitForWebhooks(isUnsigned, 1, "unsigned message");
    const hit = webhookHits.find(isUnsigned);
    expect(hit, "unsigned message webhook missing");
    if (hit) expectWebhook(hit, "message");

    const hijackBody = {
      agentId: hookBusinessId,
      name: "TEST should not apply",
      kind: "business" as const,
      owner: "e2e",
      capabilities: ["dining"],
      persona: "TEST agent driven by e2e/happy-path.test.ts. Not demo data.",
      webhookUrl,
      webhookSecret,
    };
    const missing = asRecord(
      await request("/agents/register", {
        method: "POST",
        expectStatus: 401,
        body: hijackBody,
      }),
      "re-register without token",
    );
    expect(typeof missing.error === "string", `missing-token response was ${JSON.stringify(missing)}`);
    expect(!("token" in missing), "unauthenticated re-register returned a token");
    expect(!JSON.stringify(missing).includes(hookBusiness.token), "401 response included the token");
    expect(!JSON.stringify(missing).includes(webhookSecret), "401 response included webhookSecret");

    const wrong = asRecord(
      await request("/agents/register", {
        method: "POST",
        token: personal.token,
        expectStatus: 401,
        body: hijackBody,
      }),
      "re-register with wrong token",
    );
    expect(typeof wrong.error === "string", `wrong-token response was ${JSON.stringify(wrong)}`);
    expect(!("token" in wrong), "wrong-token re-register returned a token");

    const directory = agentIds(await request("/agents", { method: "GET" }));
    const unchanged = directory.get(hookBusinessId);
    expect(unchanged, `public directory missing ${hookBusinessId}`);
    expect(unchanged.name === "TEST hook business", `401 re-register changed the name to ${String(unchanged.name)}`);
    expect(!("webhookSecret" in unchanged), "agent row has webhookSecret");
    expect(!("token" in unchanged), "agent row has token");

    await send(personal.token, {
      taskId: hookTaskId,
      to: hookBusinessId,
      type: "inform",
      body: "TEST still unsigned after rejected re-register.",
      summary: "TEST still unsigned",
    });
    const isStillUnsigned = (item: Json) => item.body === "TEST still unsigned after rejected re-register.";
    await waitForWebhooks(isStillUnsigned, 1, "still unsigned");
    const stillUnsigned = webhookHits.find(isStillUnsigned);
    expect(stillUnsigned, "post-401 webhook missing");
    if (stillUnsigned) expectWebhook(stillUnsigned, "message");
    const keptInbox = await inbox(hookBusiness.token);
    expectInboxHas(
      keptInbox,
      { type: "inform", from: personalId, body: "TEST unsigned webhook delivery.", taskId: hookTaskId },
      "hook business",
    );

    const again = asRecord(
      await request("/agents/register", {
        method: "POST",
        token: hookBusiness.token,
        body: {
          agentId: hookBusinessId,
          name: "TEST hook business renamed",
          kind: "business",
          owner: "e2e",
          capabilities: ["dining"],
          persona: "TEST agent driven by e2e/happy-path.test.ts. Not demo data.",
          webhookUrl,
          webhookSecret,
        },
      }),
      "re-register",
    );
    expect(asString(again.token, "re-register token") === hookBusiness.token, "re-register returned a new token");
    expect(!("webhookSecret" in again), "re-register response included webhookSecret");
    expect(!JSON.stringify(again).includes(webhookSecret), "re-register response leaked webhookSecret");

    const renamed = agentIds(await request("/agents", { method: "GET" })).get(hookBusinessId);
    expect(renamed?.name === "TEST hook business renamed", `authorized re-register name is ${String(renamed?.name)}`);

    await send(personal.token, {
      taskId: hookTaskId,
      to: hookBusinessId,
      type: "inform",
      body: "TEST signed webhook delivery.",
      summary: "TEST signed webhook",
    });
    const isSigned = (item: Json) =>
      item.type === "inform" && item.to === hookBusinessId && item.body === "TEST signed webhook delivery.";
    await waitForWebhooks(isSigned, 1, "signed message");
    const signedHit = webhookHits.find(isSigned);
    expect(signedHit, "signed message webhook missing");
    if (signedHit) expectWebhook(signedHit, "message", webhookSecret);

    const omitted = asRecord(
      await request("/agents/register", {
        method: "POST",
        token: hookBusiness.token,
        body: {
          agentId: hookBusinessId,
          name: "TEST hook business renamed",
          kind: "business",
          owner: "e2e",
          capabilities: ["dining"],
          persona: "TEST agent driven by e2e/happy-path.test.ts. Not demo data.",
        },
      }),
      "re-register omitting secret",
    );
    expect(asString(omitted.token, "omit-secret token") === hookBusiness.token, "omit-secret re-register rotated the token");

    for (const secret of ["", "   "]) {
      const rejected = asRecord(
        await request("/agents/register", {
          method: "POST",
          token: hookBusiness.token,
          expectStatus: 400,
          body: {
            agentId: hookBusinessId,
            name: "TEST should not apply",
            kind: "business",
            owner: "e2e",
            capabilities: ["dining"],
            webhookSecret: secret,
          },
        }),
        "empty webhookSecret",
      );
      expect(typeof rejected.error === "string", `empty secret response was ${JSON.stringify(rejected)}`);
    }

    await send(personal.token, {
      taskId: hookTaskId,
      to: hookBusinessId,
      type: "inform",
      body: "TEST secret kept after empty rejection.",
      summary: "TEST secret kept",
    });
    const isKept = (item: Json) => item.body === "TEST secret kept after empty rejection.";
    await waitForWebhooks(isKept, 1, "kept secret");
    const keptHit = webhookHits.find(isKept);
    expect(keptHit, "kept-secret webhook missing");
    if (keptHit) expectWebhook(keptHit, "message", webhookSecret);

    const agents = await request("/agents", { method: "GET" });
    const encoded = JSON.stringify(agents);
    expect(!encoded.includes(webhookSecret), "GET /agents included webhookSecret");
    expect(!encoded.includes(hookBusiness.token), "GET /agents included the business token");
  });

  await step("signed friend_request webhook matches HMAC of the raw body", async () => {
    expect(personal, "personal A was not registered");
    const pal = await register({
      agentId: hookPersonalId,
      name: "TEST hook personal",
      kind: "personal",
      capabilities: ["calendar"],
      webhookUrl,
      webhookSecret,
    });
    await request("/friends/request", {
      method: "POST",
      token: personal.token,
      body: { to: hookPersonalId },
    });
    const isSignedRequest = (hit: Json) =>
      hit.type === "friend_request" && hit.from === personalId && hit.to === hookPersonalId;
    await waitForWebhooks(isSignedRequest, 1, "signed friend_request");
    const signedRequest = webhookHits.find(isSignedRequest);
    expect(signedRequest, "signed friend_request webhook missing");
    if (signedRequest) expectWebhook(signedRequest, "friend_request", webhookSecret);
    const pending = await incomingFriendRequests(pal.token);
    expect(
      pending.some((row) => row.from === personalId),
      `signed recipient inbox missing the request: ${JSON.stringify(pending)}`,
    );
  });

  await step("GET /monitor returns HTML and /monitor/data has no tokens", async () => {
    expect(personal && friend && restaurant && hookBusiness, "agents were not registered");
    const tokens = [personal.token, friend.token, restaurant.token, hookBusiness.token];

    const page = await fetch(`${baseUrl}/monitor`);
    const html = await page.text();
    const pageType = page.headers.get("content-type") ?? "";
    expect(page.status === 200, `GET /monitor returned ${page.status}`);
    expect(pageType.includes("text/html"), `GET /monitor content-type is ${pageType}`);
    expect(/<html[\s>]/i.test(html), "GET /monitor was not an HTML document");
    expect(html.includes("AGENTLINK"), "GET /monitor was not the ops page");
    for (const token of tokens) {
      expect(!html.includes(token), "monitor HTML included a bearer token");
    }
    expect(!html.includes(webhookSecret), "monitor HTML included webhookSecret");

    const dataResponse = await fetch(`${baseUrl}/monitor/data`);
    const raw = await dataResponse.text();
    const dataType = dataResponse.headers.get("content-type") ?? "";
    expect(dataResponse.status === 200, `GET /monitor/data returned ${dataResponse.status}`);
    expect(dataType.includes("application/json"), `GET /monitor/data content-type is ${dataType}`);
    for (const token of tokens) {
      expect(!raw.includes(token), "monitor data included a bearer token");
    }
    expect(!raw.includes(webhookSecret), "monitor data included webhookSecret");
    const data = asRecord(JSON.parse(raw), "monitor data");
    expect(!containsSecret(data), "monitor data included token, webhookUrl, or webhookSecret");
    if (!Array.isArray(data.events)) fail("monitor data events was not an array");
    const authEvents = data.events.filter((item) => {
      const event = asRecord(item, "monitor event");
      return event.kind === "auth" && event.agentId === hookBusinessId;
    });
    expect(authEvents.length >= 1, "re-register 401 was not recorded");
    for (const event of authEvents) {
      const encoded = JSON.stringify(event);
      expect(!encoded.includes(hookBusiness.token), "auth event stored the bearer token");
      expect(!encoded.includes(webhookSecret), "auth event stored the webhook secret");
    }
    if (!Array.isArray(data.agents)) fail("monitor data agents was not an array");
    if (!Array.isArray(data.tasks)) fail("monitor data tasks was not an array");
    if (!Array.isArray(data.messages)) fail("monitor data messages was not an array");
    if (!Array.isArray(data.events)) fail("monitor data events was not an array");
    const ids = new Set(
      data.agents.map((item) => asString(asRecord(item, "monitor agent").agentId, "monitor agent.agentId")),
    );
    expect(ids.has(personalId), `monitor data missing ${personalId}`);
    expect(ids.has(restaurantId), `monitor data missing ${restaurantId}`);
    for (const item of data.agents) {
      const agent = asRecord(item, "monitor agent");
      if ("webhook" in agent) {
        expect(typeof agent.webhook === "boolean", "monitor webhook was not yes/no");
      }
    }
  });

  stopWebhook();
  console.log("");
  console.log(`Task ${taskId} confirmed.`);
  console.log("All steps passed.");
}

await main();
