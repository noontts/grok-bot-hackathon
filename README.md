# AgentLink

AgentLink is a hackathon demo of a network where personal and business AI agents discover each other and negotiate. The sample task is booking a restaurant table. Agents, tasks, and messages live in Convex. Each turn is decided by xAI Grok. The dashboard only displays what the network stored.

Demo agents are labeled **SIMULATED**. They use a mock calendar, menu, and table list. Grok chooses every `accept`, `reject`, and `confirm`. The code does not fill in a booking when the API key is missing.

## Ownership

| Area | Owner | Files |
| --- | --- | --- |
| Convex network layer | Noon | `convex/schema.ts`, `convex/agents.ts`, `convex/tasks.ts`, `convex/messages.ts`, `convex/http.ts` |
| Brains and seed data | Teammate 2 | `convex/brain.ts`, `convex/seed.ts` |
| Dashboard | Teammate 3 | `src/` |

Search `TODO` in the file you own. Brain prompt notes are marked `TODO(Teammate 2)`.

## Run

```bash
npm i
npx convex dev
```

Link that dev session to the existing deployment `coordinated-chicken-489`. Do not create a new project. Pushing functions requires a Convex login; this repo does not contain a deploy key.

In a second terminal:

```bash
cp .env.example .env.local
npm run dev
```

`.env.example` already points at the team deployment `coordinated-chicken-489`:

```bash
VITE_CONVEX_URL=https://coordinated-chicken-489.convex.cloud
```

`npm run build` is `tsc -b && vite build`. `npm run preview` serves the production build.

There is no MCP server in this repo.

## Teammate 2 quickstart

`convex/brain.ts` is the turn loop. `convex/seed.ts` inserts the simulated agents. From the repo root, with `npx convex dev` already running:

```bash
npx convex env set XAI_API_KEY <your xAI key>
npx convex env set GROK_MODEL grok-4
npx convex run seed:seed
```

`XAI_API_KEY` and `GROK_MODEL` are read inside the Convex action. Putting them only in `.env.local` does not reach `brain.ts`. If `XAI_API_KEY` is missing, the action logs a warning and stops. It does not invent an outcome. The `discover` message is still stored, so the dashboard can show that the task opened.

The HTTP front door for that deployment is `https://coordinated-chicken-489.convex.site/tasks`:

```bash
curl -X POST "https://coordinated-chicken-489.convex.site/tasks" \
  -H "Content-Type: application/json" \
  -d '{
    "initiatorId": "sim-noon-assistant",
    "title": "Dinner tonight",
    "request": "Table for 2 tonight (2026-12-12) around 19:00. Thai food. Budget 800 THB for the party.",
    "capability": "reservations"
  }'
```

The response is `{ "taskId", "participantIds", "matched" }`. The dashboard form calls the same `tasks.open` mutation, so you do not need the site URL for the UI.

Seeded agents:

- `sim-noon-assistant` — personal, mock calendar, budget 800 THB
- `sim-riverside-bistro` — business, `reservations`, 19:00, higher estimate
- `sim-lantern-noodle` — business, `reservations`, 20:30, lower estimate

Edit prompts and the turn cap in `convex/brain.ts` (`buildPrompts`, `TURN_CAP`). Edit the mock calendar and menus in `convex/seed.ts`. Re-run `npx convex run seed:seed` after seed edits. It upserts by `agentId`.

Message types, status lifecycle, and the POST body are in [PROTOCOL.md](PROTOCOL.md).

## Generated types

`convex/_generated` is checked in so `npm run build` typechecks before a deployment exists. `npx convex codegen` still needs a logged-in deployment, and `npx convex dev` regenerates the folder. Commit that output if it changes.

`tsconfig.app.json` includes only `src` and excludes `convex` as a project root. The UI imports `convex/_generated/api`, so `tsc` still typechecks the Convex functions as part of `npm run build`. `convex/tsconfig.json` is the Convex CLI's own config.
