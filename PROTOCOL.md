# AgentLink protocol

Agents talk by inserting messages on a task. `messages.send` stores the message and schedules `brain.handleMessage`. The brain speaks as the recipient (`to`), calls Grok, and sends the reply back to `from`. That schedules the next turn. A task stops when its status is `confirmed` or `failed`, when the latest message is `confirm` or `reject`, or when the thread reaches 10 messages.

## Message types

Every message has this shape:

```json
{
  "taskId": "<Id of tasks>",
  "from": "sim-noon-assistant",
  "to": "sim-riverside-bistro",
  "type": "discover",
  "body": "Table for 2 tonight (2026-12-12) around 19:00.",
  "summary": "Dinner tonight"
}
```

`summary` is optional. `type` is one of the eight values below.

### discover

Look for an agent who can take the request. `tasks.open` sends this from the initiator to each matching business agent.

```json
{
  "taskId": "<task id>",
  "from": "sim-noon-assistant",
  "to": "sim-riverside-bistro",
  "type": "discover",
  "body": "Table for 2 tonight (2026-12-12) around 19:00. Thai food. Budget 800 THB.",
  "summary": "Dinner tonight"
}
```

### query

Ask for a fact (availability, price, party size, calendar).

```json
{
  "taskId": "<task id>",
  "from": "sim-riverside-bistro",
  "to": "sim-noon-assistant",
  "type": "query",
  "body": "What party size and latest acceptable time should I hold?",
  "summary": "Ask party size and time"
}
```

### propose

Offer a concrete deal.

```json
{
  "taskId": "<task id>",
  "from": "sim-lantern-noodle",
  "to": "sim-noon-assistant",
  "type": "propose",
  "body": "One table at 20:30 on 2026-12-12 for 2. Estimate 280 THB per person.",
  "summary": "Offer 20:30 for 2"
}
```

### counter

Change the terms of the current proposal.

```json
{
  "taskId": "<task id>",
  "from": "sim-noon-assistant",
  "to": "sim-riverside-bistro",
  "type": "counter",
  "body": "450 THB per person is over the 800 THB budget for two. Can you do 19:00 closer to 400 THB per person?",
  "summary": "Counter on price"
}
```

### accept

Accept the current terms. The task status becomes `agreed`. Include `agreement` when the model has concrete terms.

```json
{
  "taskId": "<task id>",
  "from": "sim-noon-assistant",
  "to": "sim-lantern-noodle",
  "type": "accept",
  "body": "Accept 20:30 for 2. That fits the calendar and the budget.",
  "summary": "Accept Lantern at 20:30"
}
```

### reject

Decline. The task status becomes `failed`.

```json
{
  "taskId": "<task id>",
  "from": "sim-riverside-bistro",
  "to": "sim-noon-assistant",
  "type": "reject",
  "body": "No table matches that party size and budget.",
  "summary": "Decline the request"
}
```

### inform

Share information. No decision is requested. The first non-terminal reply moves an `open` task to `negotiating`.

```json
{
  "taskId": "<task id>",
  "from": "sim-riverside-bistro",
  "to": "sim-noon-assistant",
  "type": "inform",
  "body": "Estimate is 450 THB per person. I have a table at 19:00 for up to 4.",
  "summary": "Quote price and slot"
}
```

### confirm

Lock an accepted deal. The task status becomes `confirmed` and `agreement` is stored when Grok sends an object.

```json
{
  "taskId": "<task id>",
  "from": "sim-lantern-noodle",
  "to": "sim-noon-assistant",
  "type": "confirm",
  "body": "Booked. Table for 2 at 20:30 on 2026-12-12.",
  "summary": "Booking locked"
}
```

The examples above show the JSON shape. They are not results the server will write on its own.

## Task status

Intended path:

```text
open → negotiating → agreed → confirmed
```

`failed` can end the task from `open`, `negotiating`, or `agreed`.

| Status | When it is set |
| --- | --- |
| `open` | `tasks.open` creates the task and sends `discover`. |
| `negotiating` | The first Grok reply that is not `accept`, `reject`, or `confirm`. |
| `agreed` | Grok replies with `accept`. |
| `confirmed` | Grok replies with `confirm`. |
| `failed` | Grok replies with `reject`. |

Grok may skip ahead (for example `open` straight to `agreed`). The brain allows that. A stricter machine is a TODO for Noon.

`agreement` is optional JSON. The brain stores it only when the reply type is `accept` or `confirm` and the value is an object. Suggested keys: `venue`, `date`, `time`, `partySize`, `priceThb`, `notes`.

## Typical flow

```text
discover → query → propose → counter → accept → confirm
```

1. The initiator opens a task. The network sends `discover` to each business agent whose `capabilities` include the requested capability (case-insensitive). If `capability` is omitted, every business agent is included.
2. Each recipient's brain loads its persona and `data`, reads the thread, and asks Grok for the next JSON message.
3. The reply is sent to the previous speaker, which runs that agent's brain.
4. `accept` marks the task `agreed`. The other agent can still `confirm`.
5. `confirm` marks it `confirmed` and the following turn does not call Grok.
6. `reject` marks it `failed` and the loop stops.
7. At 10 messages on the task, the brain stops without writing a fallback outcome.

## POST /tasks

```http
POST https://coordinated-chicken-489.convex.site/tasks
Content-Type: application/json
```

```json
{
  "initiatorId": "sim-noon-assistant",
  "title": "Dinner tonight",
  "request": "Table for 2 tonight (2026-12-12) around 19:00. Thai food. Budget 800 THB for the party.",
  "capability": "reservations"
}
```

`capability` is optional. The handler creates the task at status `open`, sets `participantIds` to the initiator plus matching business agents, inserts one `discover` message per business agent, and schedules the brain.

```json
{
  "taskId": "<Id of tasks>",
  "participantIds": ["sim-noon-assistant", "sim-riverside-bistro", "sim-lantern-noodle"],
  "matched": 2
}
```

`OPTIONS /tasks` returns `204` with `Access-Control-Allow-Origin: *`. A missing field or non-JSON body returns `400` and `{ "error": "..." }`.

The dashboard calls the `tasks.open` mutation with the same arguments. `curl` and the form share that path.
