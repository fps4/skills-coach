# Documentation

Start with [`../CODEBASE.md`](../CODEBASE.md) for the repository map and
[`../GLOSSARY.md`](../GLOSSARY.md) for what the domain words mean.

## Product — why this exists

- [`product/vision.md`](product/vision.md) — the problem, who it is for, what is explicitly not in scope
- [`product/prd/0001-dutch-conversation-coach.md`](product/prd/0001-dutch-conversation-coach.md) — the first pack, and what M0 must do
- [`product/surfaces/`](product/surfaces/README.md) — **one spec per function**, each complete enough
  to rebuild that function: the Woordtrainer, the Zinspuzzel, the Oefentoets, the reading library,
  the lesson reader, the session log, progress and the rail, and the portable archive

## Architecture — how it is built

- [`architecture/overview.md`](architecture/overview.md) — system context and containers
- [`architecture/data-model.md`](architecture/data-model.md) — collections, relationships, indexes
- [`../architecture/`](../architecture/README.md) — the declared architecture in LikeC4: containers, modules,
  people and outside systems, checked on every pull request by `.github/workflows/architecture.yml`

### Decisions

Decisions are recorded in maestro, not in this repository.
[`architecture/decisions/`](architecture/decisions/README.md) lists ADR-0001 to ADR-0034 with a link to
each.

## Reference

- [`api/endpoints.md`](api/endpoints.md) — every route, its capability, and its shapes

## Guides

- [`guides/setup.md`](guides/setup.md) — running it locally
- [`guides/authoring-a-pack.md`](guides/authoring-a-pack.md) — the pack format and the importer
- [`guides/teaching-method.md`](guides/teaching-method.md) — how a block should be built, and why;
  the didactic half of authoring
- [`guides/coach-loop.md`](guides/coach-loop.md) — driving Skills Coach as the external coach
- [`guides/authoring-with-an-agent.md`](guides/authoring-with-an-agent.md) — the same loop over MCP,
  written for the model doing the authoring
- [`guides/b2-state-exam.md`](guides/b2-state-exam.md) — the Dutch B2 state exam's parts, timings and pass marks, as the
  official description gives them, with what is disagreed and what is missing
- [`guides/deployment.md`](guides/deployment.md) — the ds1 pipeline and what it needs
- [`guides/export-learner-archive.md`](guides/export-learner-archive.md) — making a learner's archive, and a count of
  what they hold, from the stopped stack's database
- [`guides/transcription.md`](guides/transcription.md) — the worker's transcription port, its adapters and the
  test that chooses the first service

## Conventions

Docs change in the same pull request as the code they describe — see
[`../CONTRIBUTING.md`](../CONTRIBUTING.md). A decision is proposed in maestro,
which numbers it; superseding one means a new decision there that says so.
