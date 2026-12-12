import { readFileSync } from "node:fs";

export type Persona = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  owner: string;
  capabilities: string[];
  persona: string;
  data: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function loadPersona(path: string): Persona {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} must be a JSON object`);
  const labeled = parsed.simulated === true || parsed.label === "SIMULATED";
  if (!labeled) {
    throw new Error(`${path} must set simulated: true or label SIMULATED`);
  }
  const { agentId, name, kind, owner, capabilities, persona, data } = parsed;
  if (typeof agentId !== "string" || typeof name !== "string" || typeof owner !== "string") {
    throw new Error(`${path} needs agentId, name, and owner`);
  }
  if (kind !== "personal" && kind !== "business") {
    throw new Error(`${path} kind must be personal or business`);
  }
  if (!Array.isArray(capabilities) || capabilities.some((item) => typeof item !== "string")) {
    throw new Error(`${path} capabilities must be an array of strings`);
  }
  if (typeof persona !== "string" || persona.trim() === "") {
    throw new Error(`${path} needs a persona string`);
  }
  return {
    agentId,
    name,
    kind,
    owner,
    capabilities,
    persona,
    data: data ?? null,
  };
}
