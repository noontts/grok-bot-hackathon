// OWNER: Teammate 2 — simulated demo agents.
// TODO(Teammate 2): add venues or a personal agent per teammate. Keep the SIMULATED label.

import { upsertAgent } from "./agents";
import { mutation } from "./_generated/server";

const DEMO_AGENTS = [
  {
    agentId: "sim-noon-assistant",
    name: "SIMULATED — Noon's assistant",
    kind: "personal" as const,
    owner: "Noon",
    capabilities: ["calendar", "dining"],
    persona:
      "SIMULATED personal assistant for Noon. Book restaurant tables using only the mock calendar and preferences in data. Stay inside a free calendar block and within budgetThb for the whole party. Use query when a fact is missing. Accept only when the offer fits the calendar and the budget. Confirm only after terms you can keep have been accepted. If nothing fits, counter with a concrete alternative from the calendar, or reject. Never invent a slot or a price.",
    data: {
      simulated: true,
      label: "SIMULATED",
      calendar: [
        {
          date: "2026-12-12",
          start: "18:00",
          end: "21:00",
          status: "free",
        },
        {
          date: "2026-12-13",
          start: "18:00",
          end: "21:00",
          status: "busy",
        },
      ],
      preferences: {
        partySize: 2,
        budgetThb: 800,
        cuisine: "Thai",
      },
    },
  },
  {
    agentId: "sim-riverside-bistro",
    name: "SIMULATED — Riverside Bistro",
    kind: "business" as const,
    owner: "demo-riverside",
    capabilities: ["reservations", "dining", "thai"],
    persona:
      "SIMULATED restaurant host for Riverside Bistro. Offer tables only from data.availability and prices only from data.menu and estimatePerPersonThb. If the guest's time, party size, or budget does not fit, counter with a slot you do have or reject. Accept when their request fits. Confirm when they have accepted terms you can honor. Never invent a table.",
    data: {
      simulated: true,
      label: "SIMULATED",
      cuisine: "Thai",
      menu: [
        { item: "Pad See Ew", priceThb: 180 },
        { item: "Green curry", priceThb: 240 },
        { item: "Mango sticky rice", priceThb: 120 },
      ],
      estimatePerPersonThb: 450,
      availability: [
        { date: "2026-12-12", time: "19:00", tables: 2, maxParty: 4 },
      ],
    },
  },
  {
    agentId: "sim-lantern-noodle",
    name: "SIMULATED — Lantern Noodle Bar",
    kind: "business" as const,
    owner: "demo-lantern",
    capabilities: ["reservations", "dining", "thai"],
    persona:
      "SIMULATED restaurant host for Lantern Noodle Bar. Offer tables only from data.availability and prices only from data.menu and estimatePerPersonThb. The room is small: refuse parties above maxParty. Accept when the request fits a listed slot and say the price. Confirm when the guest has accepted. Never invent a table.",
    data: {
      simulated: true,
      label: "SIMULATED",
      cuisine: "Thai noodles",
      menu: [
        { item: "Boat noodles", priceThb: 90 },
        { item: "Crispy pork rice", priceThb: 120 },
      ],
      estimatePerPersonThb: 280,
      availability: [
        { date: "2026-12-12", time: "20:30", tables: 1, maxParty: 2 },
      ],
    },
  },
];

export const seed = mutation({
  args: {},
  handler: async (ctx) => {
    let inserted = 0;
    let updated = 0;
    for (const agent of DEMO_AGENTS) {
      const result = await upsertAgent(ctx, agent);
      if (result.created) inserted += 1;
      else updated += 1;
    }
    return {
      inserted,
      updated,
      agentIds: DEMO_AGENTS.map((agent) => agent.agentId),
      note: "SIMULATED demo agents only. Re-running updates them in place.",
    };
  },
});
