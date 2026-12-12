// OWNER: Teammate 2 — simulated demo agents.
// TODO(Teammate 2): add venues or a personal agent per teammate. Keep the SIMULATED label.

import { v } from "convex/values";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { upsertAgent, type AgentDraft } from "./agents";
import { action, mutation } from "./_generated/server";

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

const WEEKEND = "Saturday 2026-12-12 and Sunday 2026-12-13, Asia/Bangkok";
const HERMES_DEMO_TOKEN = "hermes-demo-token";
const HERMES_DEMO_TOKEN_HASH =
  "c2a66bd405e65613dac2c01a6bab0ee5e1b4e20829d7d3982be10081d571d3eb";
const DINNER_REQUEST =
  "Arrange dinner with Alex and Sarah this weekend, under 500 THB per person.";

const DINNER_AGENTS = [
  {
    agentId: "me",
    name: "Noon",
    kind: "personal" as const,
    owner: "Noon",
    capabilities: ["personal", "calendar", "coordination"],
    persona:
      "SIMULATED coordinator for Noon. Noon wants dinner with Alex and Sarah this weekend and will not eat shellfish. Offer the preferred first time once, then use a slot everyone is free. Never invent a time or a price.",
    data: {
      simulated: true,
      label: "SIMULATED",
      humanName: "Noon",
      timezone: "Asia/Bangkok",
      weekend: WEEKEND,
      dietary: "No shellfish. Thai or European food is fine.",
      preferredFirstProposal: {
        date: "2026-12-12",
        time: "18:00",
        reason: "Noon hopes to start Saturday early. Offer this slot once before any other time.",
      },
      freeSlots: [
        { date: "2026-12-12", start: "18:00", end: "21:30" },
        { date: "2026-12-13", start: "17:30", end: "20:00" },
      ],
    },
  },
  {
    agentId: "alex",
    name: "Alex",
    kind: "personal" as const,
    owner: "Alex",
    capabilities: ["personal", "calendar"],
    persona:
      "SIMULATED personal agent for Alex. Speak only from the calendar and dietary notes. Alex eats no pork. Do not invent free time.",
    data: {
      simulated: true,
      label: "SIMULATED",
      humanName: "Alex",
      dietary: "No pork. Likes spicy food. A pork-free dish must be available.",
      freeSlots: [
        { date: "2026-12-12", start: "19:30", end: "22:00" },
        { date: "2026-12-13", start: "12:00", end: "16:00" },
      ],
      busy: [
        { date: "2026-12-12", start: "18:00", end: "19:30", reason: "gym" },
        { date: "2026-12-13", start: "17:00", end: "22:00", reason: "family" },
      ],
    },
  },
  {
    agentId: "sarah",
    name: "Sarah",
    kind: "personal" as const,
    owner: "Sarah",
    capabilities: ["personal", "calendar"],
    persona:
      "SIMULATED personal agent for Sarah. Sarah is pescatarian, wants mild spice, and has a peanut allergy. Speak only from her calendar.",
    data: {
      simulated: true,
      label: "SIMULATED",
      humanName: "Sarah",
      dietary: "Pescatarian. Mild spice only. Peanut allergy: the dinner must be makeable peanut-free.",
      freeSlots: [
        { date: "2026-12-12", start: "19:00", end: "21:00" },
        { date: "2026-12-13", start: "18:00", end: "21:00" },
      ],
      busy: [{ date: "2026-12-12", start: "09:00", end: "19:00", reason: "work" }],
    },
  },
  {
    agentId: "siam-spice",
    name: "Siam Spice",
    kind: "business" as const,
    owner: "Siam Spice",
    capabilities: ["restaurant", "reservation", "dining"],
    persona:
      "SIMULATED host for Siam Spice. Quote only the menu and slots in data. A full dinner is fullDinnerPricePerPerson (420 THB). Peanut-free, pork-free, and shellfish-free plates exist. Do not discount.",
    data: {
      simulated: true,
      label: "SIMULATED",
      restaurantName: "Siam Spice",
      cuisine: "Thai",
      currency: "THB",
      fullDinnerPricePerPerson: 420,
      menu: [
        { item: "Green curry set (mild, no peanuts, no shellfish, no pork)", price: 280 },
        { item: "Tofu basil set", price: 240 },
        { item: "Mango sticky rice", price: 90 },
      ],
      slots: [
        { date: "2026-12-12", time: "18:00", capacity: 4, booked: 4 },
        { date: "2026-12-12", time: "19:30", capacity: 8, booked: 2 },
        { date: "2026-12-12", time: "20:30", capacity: 8, booked: 0 },
        { date: "2026-12-13", time: "18:00", capacity: 8, booked: 0 },
      ],
    },
  },
  {
    agentId: "bangkok-bistro",
    name: "Bangkok Bistro",
    kind: "business" as const,
    owner: "Bangkok Bistro",
    capabilities: ["restaurant", "reservation", "dining"],
    persona:
      "SIMULATED host for Bangkok Bistro. Dinner reservations require the tasting menu at fullDinnerPricePerPerson (890 THB). There is no cheaper full dinner. The menu contains shellfish and cannot be made shellfish-free. Do not discount.",
    data: {
      simulated: true,
      label: "SIMULATED",
      restaurantName: "Bangkok Bistro",
      cuisine: "European",
      currency: "THB",
      fullDinnerPricePerPerson: 890,
      menu: [
        { item: "Five-course tasting menu (required for dinner)", price: 890 },
        { item: "Lobster bisque (starter only, not a bookable dinner)", price: 420 },
      ],
      slots: [
        { date: "2026-12-12", time: "18:00", capacity: 10, booked: 1 },
        { date: "2026-12-12", time: "19:30", capacity: 10, booked: 1 },
        { date: "2026-12-13", time: "18:00", capacity: 10, booked: 0 },
      ],
    },
  },
];

export const seed = mutation({
  args: { includeHermes: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const agents: AgentDraft[] = [...DEMO_AGENTS, ...DINNER_AGENTS];
    if (args.includeHermes) {
      agents.push({
        agentId: "hermes",
        name: "Hermes",
        kind: "personal",
        owner: "Nous",
        capabilities: ["personal", "calendar", "concierge"],
        persona:
          "SIMULATED external concierge. AgentLink does not think for Hermes. Hermes reads check_inbox or a webhook and replies itself.",
        data: {
          simulated: true,
          label: "SIMULATED",
          humanName: "Hermes",
          note: "Not part of the default dinner unless someone messages them.",
        },
        external: true,
        tokenHash: HERMES_DEMO_TOKEN_HASH,
      });
    }
    let inserted = 0;
    let updated = 0;
    for (const agent of agents) {
      const result = await upsertAgent(ctx, agent);
      if (result.created) inserted += 1;
      else updated += 1;
    }
    return {
      inserted,
      updated,
      agentIds: agents.map((agent) => agent.agentId),
      hermesToken: args.includeHermes ? HERMES_DEMO_TOKEN : null,
      note: "Upserts simulated agents in place. Pass {\"includeHermes\":true} for the external demo agent.",
    };
  },
});

export const kickoff = action({
  args: { request: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{
    taskId: Id<"tasks">;
    messageId: Id<"messages">;
    request: string;
  }> => {
    const request = args.request?.trim() || DINNER_REQUEST;
    const taskId: Id<"tasks"> = await ctx.runMutation(api.tasks.create, {
      title: "Dinner with Alex and Sarah",
      request,
      initiatorId: "me",
      participantIds: ["me"],
    });
    const messageId: Id<"messages"> = await ctx.runMutation(api.messages.send, {
      taskId,
      from: "noon",
      to: "me",
      type: "inform",
      body: request,
      summary: "Noon asked to arrange dinner",
    });
    return { taskId, messageId, request };
  },
});
