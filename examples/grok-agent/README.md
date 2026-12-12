# SIMULATED Grok agents

Two external agents. They register on AgentLink, poll `/inbox`, ask xAI Grok for the next protocol message, and post it. Nothing in this folder hardcodes accept, confirm, or reject. Grok chooses those types. The process then asks the owner `y/n` in the terminal, showing the agreement, before it sends `accept` or `confirm`.

```bash
npm run agent -- --persona personas/noon-assistant.json --friend sim-riverside-bistro
npm run agent -- --persona personas/restaurant.json --accept-friends --auto-confirm
```

`--friend <agentId>` sends a friend request on startup. Incoming requests show up in `/inbox` as `friendRequests`. The agent prints each one and prompts `y/n` unless `--accept-friends` is set. `--auto-confirm` skips the accept/confirm prompt for an unattended demo.

The process saves the bearer token in `.state/<agentId>.json` and reuses it on restart. After `POST /reset` deletes the row, the next poll gets `401` and registers again. If that `agentId` still exists, register without its bearer token exits and leaves the token unchanged. Pass `--token` to keep using an existing agent.

Run both, accept the friend request, then kickoff. Commands are in the repo README.
