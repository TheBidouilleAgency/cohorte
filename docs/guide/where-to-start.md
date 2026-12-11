# Where a feature starts

Every feature ends as the same file: a frozen `specs/<id>.md`, which `/cohorte-build` (or the autopilot)
builds. There are two ways to get there. They differ by **who asks for the work**.

| | You ask (developer) | Someone else asks (the business, a client) |
|---|---|---|
| Start with | `/cohorte-ticket` with an idea or raw material (a mail, a trace, a ticket you were sent), or straight to `/cohorte-spec` with a bug | `/cohorte-ticket` — a conversation with that person, in their words, never about code |
| Then | `/cohorte-spec` freezes one ticket (a bug: a short patch spec), then build → review → fix → verify → ship | they validate the tickets (CP0) → `cohorte run <epic>`, or `/cohorte-plan <ticket>` frames one with you (CP1) and the autopilot builds it |
| What exists afterwards | the spec, in the repo | tickets, a feature record, checkpoints CP0–CP3: [the company flow](company-flow.md) |
| Who signs off | you | the requester validates the ticket (CP0); you approve the plan (CP1) and the ship (CP3) |

Bridges between the two:

- `/cohorte-spec <ticket>` freezes a spec under an existing ticket's id.
- `cohorte adopt <id>` brings a spec written in a plain session into the company flow, at the step its files say.
- `/cohorte-audit` proposes its top findings as `tech` or `bug` tickets.

**Rule of thumb:** if you could be asked "did you build what I asked for?" by someone other than yourself, start
with `/cohorte-ticket`; otherwise `/cohorte-spec` takes a bug directly.
