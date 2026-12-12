// OWNER: Teammate 2 — simulated demo agents, including the dinner cast.
// Upserts by agentId. Does not delete tasks or messages.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, mutation } from "./_generated/server";

const DINNER_REQUEST =
  "Arrange dinner with Alex and Sarah this weekend, under 500 THB per person.";

type SeedAgent = {
  agentId: string;
  name: string;
  kind: "personal" | "business";
  owner: string;
  capabilities: string[];
  persona: string;
  data: unknown;
  token: string;
};

const SIM_AGENTS: SeedAgent[] = [
  {
    agentId: "sim-noon-assistant",
    name: "SIMULATED — Noon's assistant",
    kind: "personal",
    owner: "Noon",
    capabilities: ["calendar", "dining"],
    persona:
      "SIMULATED personal assistant for Noon. Book restaurant tables using only the mock calendar. Stay inside a free block and within budget.",
    token: "seed-sim-noon-assistant",
    data: {
      simulated: true,
      label: "SIMULATED",
      calendar: [{ date: "2026-12-12", start: "18:00", end: "21:00", status: "free" }],
      preferences: { partySize: 2, budgetThb: 800, cuisine: "Thai" },
    },
  },
  {
    agentId: "sim-riverside-bistro",
    name: "SIMULATED — Riverside Bistro",
    kind: "business",
    owner: "demo-riverside",
    capabilities: ["reservations", "dining", "thai"],
    persona: "SIMULATED restaurant host for Riverside Bistro. Offer only listed tables and prices.",
    token: "seed-sim-riverside-bistro",
    data: {
      simulated: true,
      label: "SIMULATED",
      cuisine: "Thai",
      estimatePerPersonThb: 450,
      availability: [{ date: "2026-12-12", time: "19:00", tables: 2, maxParty: 4 }],
    },
  },
  {
    agentId: "sim-lantern-noodle",
    name: "SIMULATED — Lantern Noodle Bar",
    kind: "business",
    owner: "demo-lantern",
    capabilities: ["reservations", "dining", "thai"],
    persona: "SIMULATED restaurant host for Lantern Noodle Bar. The room is small.",
    token: "seed-sim-lantern-noodle",
    data: {
      simulated: true,
      label: "SIMULATED",
      cuisine: "Thai noodles",
      estimatePerPersonThb: 280,
      availability: [{ date: "2026-12-12", time: "20:30", tables: 1, maxParty: 2 }],
    },
  },
];

const DINNER_AGENTS: SeedAgent[] = [
  {
    agentId: "me",
    name: "Noon",
    kind: "personal",
    owner: "Noon",
    capabilities: ["personal", "calendar", "coordination"],
    persona: "SIMULATED coordinator for Noon. Dinner with Alex and Sarah, no shellfish.",
    token: "seed-me",
    data: {
      simulated: true,
      humanName: "Noon",
      preferredFirstProposal: { date: "2026-12-12", time: "18:00" },
      freeSlots: [
        { date: "2026-12-12", start: "18:00", end: "21:30" },
        { date: "2026-12-13", start: "17:30", end: "20:00" },
      ],
    },
  },
  {
    agentId: "alex",
    name: "Alex",
    kind: "personal",
    owner: "Alex",
    capabilities: ["personal", "calendar"],
    persona: "SIMULATED agent for Alex. No pork. Free Saturday from 19:30.",
    token: "seed-alex",
    data: {
      simulated: true,
      humanName: "Alex",
      dietary: "No pork.",
      freeSlots: [{ date: "2026-12-12", start: "19:30", end: "22:00" }],
      busy: [{ date: "2026-12-12", start: "18:00", end: "19:30", reason: "gym" }],
    },
  },
  {
    agentId: "sarah",
    name: "Sarah",
    kind: "personal",
    owner: "Sarah",
    capabilities: ["personal", "calendar"],
    persona: "SIMULATED agent for Sarah. Pescatarian, peanut allergy, free Saturday 19:00-21:00.",
    token: "seed-sarah",
    data: {
      simulated: true,
      humanName: "Sarah",
      dietary: "Pescatarian. Peanut allergy.",
      freeSlots: [{ date: "2026-12-12", start: "19:00", end: "21:00" }],
      busy: [{ date: "2026-12-12", start: "09:00", end: "19:00", reason: "work" }],
    },
  },
  {
    agentId: "siam-spice",
    name: "Siam Spice",
    kind: "business",
    owner: "Siam Spice",
    capabilities: ["restaurant", "reservation", "dining"],
    persona: "SIMULATED host. Full dinner is 420 THB per person.",
    token: "seed-siam-spice",
    data: {
      simulated: true,
      restaurantName: "Siam Spice",
      fullDinnerPricePerPerson: 420,
      slots: [{ date: "2026-12-12", time: "19:30", capacity: 8, booked: 2 }],
    },
  },
  {
    agentId: "bangkok-bistro",
    name: "Bangkok Bistro",
    kind: "business",
    owner: "Bangkok Bistro",
    capabilities: ["restaurant", "reservation", "dining"],
    persona: "SIMULATED host. The only bookable dinner is 890 THB per person.",
    token: "seed-bangkok-bistro",
    data: {
      simulated: true,
      restaurantName: "Bangkok Bistro",
      fullDinnerPricePerPerson: 890,
      slots: [{ date: "2026-12-12", time: "19:30", capacity: 10, booked: 1 }],
    },
  },
];

export const seed = mutation({
  args: { includeHermes: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const agents: SeedAgent[] = [...SIM_AGENTS, ...DINNER_AGENTS];
    if (args.includeHermes) {
      agents.push({
        agentId: "hermes",
        name: "Hermes",
        kind: "personal",
        owner: "Nous",
        capabilities: ["personal", "calendar", "concierge"],
        persona: "External concierge. The bridge does not think for Hermes.",
        token: "hermes-demo-token",
        data: { simulated: true, humanName: "Hermes" },
      });
    }

    let inserted = 0;
    let updated = 0;
    for (const agent of agents) {
      const existing = await ctx.db
        .query("agents")
        .withIndex("by_agentId", (q) => q.eq("agentId", agent.agentId))
        .unique();
      if (existing) {
        await ctx.db.patch(existing._id, {
          name: agent.name,
          kind: agent.kind,
          owner: agent.owner,
          capabilities: agent.capabilities,
          persona: agent.persona,
          data: agent.data,
          token: agent.token,
        });
        updated += 1;
      } else {
        await ctx.db.insert("agents", agent);
        inserted += 1;
      }
    }

    return {
      inserted,
      updated,
      agentIds: agents.map((agent) => agent.agentId),
      hermesToken: args.includeHermes ? "hermes-demo-token" : null,
    };
  },
});

export const kickoff = action({
  args: { request: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ taskId: Id<"tasks">; request: string }> => {
    const request = args.request?.trim() || DINNER_REQUEST;
    const created: {
      ok: boolean;
      taskId?: Id<"tasks">;
      error?: string;
    } = await ctx.runMutation(internal.tasks.createFor, {
      title: "Dinner with Alex and Sarah",
      request,
      initiatorId: "me",
      participantIds: ["alex", "sarah", "siam-spice", "bangkok-bistro"],
    });
    if (!created.ok || !created.taskId) {
      throw new Error(created.error ?? "Could not create the dinner task");
    }
    const sent: { ok: boolean; error?: string } = await ctx.runMutation(internal.messages.append, {
      taskId: created.taskId,
      from: "me",
      to: "alex",
      type: "query",
      body: request,
      summary: "Noon asked to arrange dinner",
    });
    if (!sent.ok) throw new Error(sent.error ?? "Could not send the kickoff");
    return { taskId: created.taskId, request };
  },
});
