# Snapreacher

Time-travel debugging for AI agents, built on [Virtax](https://virtax.dev).

Snapreacher runs an agent inside a Virtax machine and records every outbound call it makes. At each step it captures a Virtax Point: memory, processes and disks. Any step can be forked into a new live machine, safely, with the same or an edited response.

- Idea: [docs/idea.md](docs/idea.md)
- Technical spec: [docs/spec.md](docs/spec.md)

> Work in progress for the virtax holiday hackathon (21 Dec 2026 – 2 Jan 2027).

## Layout

| Path | What |
|---|---|
| `apps/snapreacherd` | Host service: API, orchestrator, record/replay gateway, SQLite store |
| `apps/web` | Single-page timeline, branches and diff |
| `guest/guestd` | In-VM HTTPS proxy, call channel, clone handshake |
| `guest/image` | Agent template image (CA, guestd, agent) |
| `packages/core` | Shared Zod schemas and call-channel frames |
| `packages/sdk` | Optional step labels and `onClone` hook |
| `packages/virtax-adapter` | `ComputeProvider` interface with Virtax and mock implementations |
| `infra/boxd` | Dev environment: a nested Ubuntu VM on a boxd machine running single-node Virtax |

## License

Apache-2.0
