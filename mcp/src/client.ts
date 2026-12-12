export class AgentLinkError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AgentLinkError";
    this.status = status;
  }
}

type CallOptions = {
  method: "GET" | "POST";
  body?: unknown;
  query?: Record<string, string | undefined>;
  auth?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function baseUrl(): string {
  const url = process.env.AGENTLINK_URL?.trim().replace(/\/$/, "");
  if (!url) {
    throw new AgentLinkError("Set AGENTLINK_URL to the Convex site URL", 0);
  }
  return url;
}

export async function agentLink(path: string, options: CallOptions): Promise<unknown> {
  const url = new URL(`${baseUrl()}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value) url.searchParams.set(key, value);
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-AgentLink-Client": "mcp",
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.auth !== false) {
    const token = process.env.AGENTLINK_TOKEN?.trim();
    if (!token) {
      throw new AgentLinkError(
        "Set AGENTLINK_TOKEN to the bearer token from register_agent",
        401,
      );
    }
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    method: options.method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text };
    }
  }
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === "string"
        ? payload.error
        : response.statusText || "Request failed";
    throw new AgentLinkError(message, response.status);
  }
  return payload;
}
