# Instructions for coding agents

Read [`CODEBASE.md`](CODEBASE.md) for the map and [`GLOSSARY.md`](GLOSSARY.md) for the vocabulary.
This file is the set of rules that override convenience.

## Four rules that are not preferences

1. **The runtime generates nothing.** Do not add a model client, an API key, or any call to a
   language model in `api/`. Correction and authoring reach the system through `/coach/v1` and
   nowhere else. If a feature seems to need generation, it needs a coach-API endpoint instead.
   ([ADR-0001](https://maestro.fps4.nl/artifacts/art-k1rxg0twaw))

2. **`api/src/domain/` stays pure.** No database, no HTTP, no fastify, no clock reads that aren't
   passed in. It is imported by tests as a specification. If you need persistence, you are writing a
   service, not a domain rule.

3. **This repository is public and holds no content and no personal data.** Do not commit training
   material, learner answers, error logs or session logs — not in fixtures, not in tests, not in
   examples. Test data is synthetic. A skill in the tree is `skills/<id>/skill.yaml` plus its guides;
   the only skill committed whole, blocks included, is `skills/demo-*`.
   ([ADR-0006](https://maestro.fps4.nl/artifacts/art-69vqf82kdw))

   The one exception, granted narrowly, is a skill's reference guides at `skills/<id>/guides/*.md` —
   curated, impersonal, public material the cards are written from
   ([ADR-0029](https://maestro.fps4.nl/artifacts/art-qr80nvm7ad)). It is not a
   licence to put content in the tree: the cards themselves are content and live in the database. A
   guide names no employer, client, person, project or job posting; `web/src/lib/guides.test.ts`
   fails the build on the known ones, and that guard is load-bearing, not decorative.

4. **Skills Coach owns no identity.** No user table, no credentials, no password handling, no
   callback to identity-service to make an authorization decision. Everything needed arrives on the
   verified token. An unrecognised role grants no capabilities and is logged.
   ([ADR-0002](https://maestro.fps4.nl/artifacts/art-0k4nzt24qm))

## Assessment output is advisory

Ratings, mastery signals and error-log statuses are learning aids. Do not build a feature that emits
a persisted, consequential competency score about a person — one that could feed an employment,
admission or certification decision. Keep assessment output advisory, keep a human final, and keep it
auditable. This is a legal boundary, not a design taste.

## Working in this repo

- Tests first for anything in `domain/`. The test names should read as the rule they encode.
- When you change behaviour that the original Dutch program specified in prose, update the mapping
  table in `CODEBASE.md` in the same change.
- A new decision that constrains future work gets an ADR, proposed in maestro as a Decision of the
  product `skills-coach` ([`docs/architecture/decisions/`](docs/architecture/decisions/README.md)
  links the ones in force), not added as a file. A new endpoint gets a row in
  `docs/api/endpoints.md`, in the same PR as the code.
- Prefer extending the pack contract over special-casing a pack. If the Dutch pack needs something,
  ask what the general shape of that need is first.
- Run `make check` before you consider work done — it runs what CI runs.

## What CI enforces

`.github/workflows/dod.yml` blocks a merge on: no committed secrets (gitleaks), both images
building, typecheck and lint passing, unit and integration tests green against a real MongoDB, and no
fixable HIGH/CRITICAL dependency advisories (Trivy). None of these are advisory.
