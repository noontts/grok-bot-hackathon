// OWNER: Noon — wipe demo tables. Guarded by the HTTP reset route.

import { internalMutation } from "./_generated/server";

export const wipe = internalMutation({
  args: {},
  handler: async (ctx) => {
    const counts = { messages: 0, tasks: 0, agents: 0, friendships: 0, events: 0 };
    for (const table of ["messages", "tasks", "friendships", "events", "agents"] as const) {
      const docs = await ctx.db.query(table).collect();
      for (const doc of docs) {
        await ctx.db.delete(doc._id);
      }
      counts[table] = docs.length;
    }
    return counts;
  },
});
