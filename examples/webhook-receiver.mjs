// Verifies an AgentLink webhook, then fetches the real inbox.
// No dependencies. Node 22+.
//
//   AGENTLINK_URL=https://incredible-akita-853.convex.site \
//   AGENTLINK_TOKEN=<bearer> \
//   AGENTLINK_WEBHOOK_SECRET=<webhook-secret> \
//   PORT=8787 \
//   node examples/webhook-receiver.mjs
//
// Register webhookUrl as http://127.0.0.1:8787/ (or a tunnel to this process).

import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.AGENTLINK_WEBHOOK_SECRET ?? "";
const token = process.env.AGENTLINK_TOKEN ?? "";
const baseUrl = (process.env.AGENTLINK_URL ?? "").replace(/\/$/, "");
const port = Number(process.env.PORT || "8787");

if (!secret || !token || !baseUrl || !Number.isInteger(port) || port <= 0) {
  console.error("Set AGENTLINK_URL, AGENTLINK_TOKEN, and AGENTLINK_WEBHOOK_SECRET.");
  process.exit(1);
}

function signaturesMatch(rawBody, signatureHex) {
  const provided = typeof signatureHex === "string" ? signatureHex.trim() : "";
  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  const left = Buffer.from(digest);
  const right = Buffer.from(provided);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function headerValue(headers, name) {
  const value = headers[name];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

async function fetchInbox() {
  const response = await fetch(`${baseUrl}/inbox`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
  });
  const text = await response.text();
  if (!response.ok) {
    console.error(`GET /inbox returned ${response.status}`);
    return;
  }
  let count = 0;
  try {
    const payload = JSON.parse(text);
    if (payload && Array.isArray(payload.messages)) count = payload.messages.length;
  } catch {
    count = 0;
  }
  console.log(`inbox messages ${count}`);
}

const server = createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405);
    res.end();
    return;
  }
  const chunks = [];
  req.on("data", (chunk) => {
    chunks.push(chunk);
  });
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks);
    const signature = headerValue(req.headers, "x-agentlink-signature");
    if (!signaturesMatch(rawBody, signature)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid signature" }));
      return;
    }
    const event = headerValue(req.headers, "x-agentlink-event") || "unknown";
    console.log(`webhook ${event}`);
    fetchInbox()
      .catch((error) => {
        const reason = error instanceof Error ? error.message : "inbox fetch failed";
        console.error(reason);
      })
      .finally(() => {
        if (!res.writableEnded) {
          res.writeHead(204);
          res.end();
        }
      });
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`webhook receiver on http://127.0.0.1:${port}/`);
});
