---
title: Deployment
status: current
date: 2026-10-30
---

# Deployment

This repository builds and publishes Skills Coach's images. It does not deploy them. A green `dod`
on `main` triggers `publish-images`, which pushes both images to GHCR. A private operations
repository deploys them by digest to the self-hosted Docker host. This repository is public, so
nothing in it runs on that host, and it holds no deploy credential
([fps4/maestro ADR-0017](https://github.com/fps4/maestro/blob/main/docs/decisions/0017-the-tenant-repository-runs-the-pipeline.md)).

## The pipeline

```
push to main ──▶ dod ──(success)──▶ publish-images ──▶ ghcr.io/fps4/skills-coach-{api,web,worker}
                 │                    │                    :<sha>, then :main
                 ├ secret-scan        ├ build each image
                 ├ api-build          ├ scan it (a fixable critical blocks)
                 ├ web-build          ├ CycloneDX SBOM
                 ├ worker-build       ├ push :<sha>, attest provenance + SBOM
                 ├ test               └ move :main once all three are published
                 ├ pack-import
                 └ dependency-scan
                                      ▼
                    operations repository: resolve :main → digest, verify provenance,
                    deploy by digest, check the public URLs
```

Every `dod` job is blocking, and every job runs on GitHub-hosted runners. `api-build` and
`web-build` check more than that the code compiles: the build stage of each Dockerfile *is* the
gate (typecheck, lint, and for web the tests), and the runtime stage copies from it, so nothing that
failed can be shipped.

## Published images

| Image | Tags |
|---|---|
| `ghcr.io/fps4/skills-coach-api` | `:<commit sha>`, `:main` |
| `ghcr.io/fps4/skills-coach-web` | `:<commit sha>`, `:main` |
| `ghcr.io/fps4/skills-coach-worker` | `:<commit sha>`, `:main` |

Each image is scanned before the push, carries a CycloneDX SBOM, and has build provenance attested
against its digest. `:main` moves only after every image of a commit is published, so it never
pairs images from different commits. To check one:

```sh
gh attestation verify oci://ghcr.io/fps4/skills-coach-api:main --repo fps4/skills-coach
```

The deploy accepts an image only with provenance from this repository's `publish-images` on `main`,
built on a GitHub-hosted runner.

## Configuration

**Build time.** The web image's browser-facing values are build arguments from
`infra/docker/web.production.env`. Next inlines them into the bundle, so they are public by
construction.

**Run time.** Runtime configuration lives with the deployment, not here: the non-secret values in
the operations repository, and the secrets in a file on the host only. The api needs
`MONGO_PASSWORD`, and the deploy fails rather than falling back to the default if it is unset.

The api has no `ANTHROPIC_API_KEY` or equivalent, and will not have one: the runtime holds no model
client (ADR-0001), and only ever verifies tokens. The **word worker** (ADR-0034) is the one service
with a model key. It needs:

| Variable | Kind | What |
|---|---|---|
| `ANTHROPIC_API_KEY` | secret | The model key. |
| `WORKER_CLIENT_SECRET` | secret | The worker client's; the worker mints its own token with it. |
| `COACH_TOKEN_URL`, `WORKER_CLIENT_ID` | config | The realm's token endpoint and `skills-coach-worker`, the client that holds the `worker` role. |
| `COACH_API_URL` | config | The api in-network, `http://api:8000`. |
| `WORKER_MODEL` | config | The model that fills in a word. Default `claude-opus-5-5`. |
| `WORKER_MODEL_CORRECT` | config | The model that corrects a written answer ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §6): the smallest that does the task. Default `claude-haiku-5-5`; raise it only when corrections are shown to need more. The start log names each task's model. |
| `WORKER_MODEL_DRILLS` | config | The model that writes the six drills of a request for drills ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §5, [ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §6): the smallest that does the task. Default `claude-haiku-5-5`. A request whose drills break their form's rule is asked for once more, so it can cost two calls; both are posted as its cost. |
| `WORKER_MODEL_REPLY` | config | The model that writes the short spoken reply to a recording ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §4 step 4, §6): the smallest that does the task. Default `claude-haiku-5-5`. A reply that breaks its rules (more than three sentences, no question or two) is asked for once more, so it can cost two calls; both are posted as its cost. |
| `WORKER_PRICES` | config | Optional JSON laid over the worker's price table (US dollars per million tokens), `{"claude-haiku-5-5":{"inputPerMTok":1,"outputPerMTok":5}}`. The defaults are in `worker/src/prices.ts`; **check them against the provider's current price list** and set this when they differ — the cost posted with each correction or set of drills, and so the weekly limit, is worked out from them. The worker will not start when `WORKER_MODEL_CORRECT`, `WORKER_MODEL_DRILLS` or `WORKER_MODEL_REPLY` has no price. |
| `WORKER_POLL_SECONDS` | config | 5 seconds. |
| `WORKER_TRANSCRIBE` | config | The transcription service for recordings, `openai`, `deepgram` or `elevenlabs` ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §5). Not set: the recordings queue idles and the start log says so. Which one is chosen by a test on real recordings; see [`transcription.md`](transcription.md), which also lists `WORKER_TRANSCRIBE_MODEL`, `WORKER_TRANSCRIBE_TIMEOUT_SECONDS` and `WORKER_TRANSCRIBE_PRICES`. |
| `WORKER_SPEECH` | config | The speech service the reply is spoken through, `deepgram` or `elevenlabs` ([ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §5). Not set: the reply is posted as text alone and the start log says so once. Set but unusable: the reply step idles and the log says why; transcript and correction go on. See [`speech.md`](speech.md), which also lists `WORKER_SPEECH_MODEL`, `WORKER_SPEECH_VOICE`, `WORKER_SPEECH_TIMEOUT_SECONDS` and `WORKER_SPEECH_PRICES`. |
| `WORKER_LISTENING_PART_CHARACTERS` | config | The most characters of a listening text sent to the speech service in one call (default 1800); a longer text is spoken in parts and joined. See [`speech.md`](speech.md). |
| `WORKER_LISTENING_BYTES_PER_CHARACTER` | config | Replaces the size estimate that stops a listening text whose WAV would pass the api's 10 MB before anything is spoken. See [`speech.md`](speech.md). |
| `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` | secret | The key of the service `WORKER_TRANSCRIBE` or `WORKER_SPEECH` names; only that one is read. |

The old names `COACH_CLIENT_ID` and `COACH_CLIENT_SECRET` are still read for one release when the
`WORKER_*` ones are unset, so a deployment keeps working with the coach client and the `coach` role
until the realm has `skills-coach-worker`; the worker logs which client it signs in as at start, and
a warning while it reads the old names. To switch: register the client and role in identity-service
(ADR-0002), set `WORKER_CLIENT_ID` and `WORKER_CLIENT_SECRET`, unset the old two, recreate the container.

Without either secret the worker logs which is missing and idles, so it can be deployed before they
exist; set them and recreate the container. Its log is `docker logs skills-coach-worker`: one line per word filled in or answer
corrected (with the model and what the correction cost), and a warning with a retry time for one that was not.

## Networking

Everything binds to loopback. The shared reverse proxy fronts the domain and routes `/` to `web`. It
needs **no `/api` rule**: the Next server proxies `/api/*` to the api service itself, because that
is what can turn the session cookie into an `Authorization` header (see
[ADR-0002](https://maestro.fps4.nl/artifacts/art-0k4nzt24qm)).

Identity is the fps4 realm on AWS, reached at its public issuer. The api fetches the JWKS from
there like any other client.

## Operator tasks

Four writes to the live deployment run as named, manually dispatched tasks in the operations
repository, dry by default. Each one runs the deployed api image on the host:

| Task | What it does |
|---|---|
| `publish-pack` | Publishes `skills/<id>/skill.yaml` as baked into the running api image (ADR-0029). It never publishes blocks. |
| `load-reading` | Loads a directory of prepared articles on the host into one learner's library (ADR-0017) |
| `remove-pack` | Deletes a pack, and optionally every learner's work in it |
| `retopic-cards` | Moves a deck's cards onto the topic ids its manifest declares (ADR-0032) |

A fifth is not one of those: `export:archive` writes one learner's archive, by user id, and counts what
they hold. It is run by hand on the host against the **stopped** stack's database, so the site is not
served again to make it. See [`export-learner-archive.md`](export-learner-archive.md).

`publish-pack` and `load-reading` need a coach token. The coach client secret that mints it stays on
the host: the token is minted there and is never written anywhere. `remove-pack` and
`retopic-cards` use the api container's own environment, so no credential is handled at all.

Because `publish-pack` reads the manifest from the deployed image, a new or changed manifest is
merged and deployed first, then published.

## First deploy

1. **Register the application in identity-service.** It needs audience `skills-coach`, a role
   catalogue of `learner` and `coach`, a web client (`skills-coach-web`, password grant) and a coach
   client (client-credentials). Then assign users. This is operator configuration, not code.

2. **Publish a pack.** The deployment starts empty: no content is committed
   ([ADR-0006](https://maestro.fps4.nl/artifacts/art-69vqf82kdw)).
   Run the `publish-pack` operator task, then author blocks through the coach API with a coach token.

## Operating

**Logs** are JSON lines on stdout: `docker logs skills-coach-api`.

**Backups.** MongoDB is the only copy of everything: content, learner state, and history. Content
authored directly through the coach API exists nowhere else. `infra/docker/backup.sh` dumps the
`skills-coach` database to `/mnt/backup/skills-coach` on the host, keeping 30 days.

It runs from the **host crontab**, not from a pipeline, because a pipeline cannot write host paths
and `on: schedule` is best-effort
([ADR-0013](https://maestro.fps4.nl/artifacts/art-zd5n50hxe8)). The host holds a
clone of this repository; `git -C ~/skills-coach pull` is what picks up a change to the script.

```sh
0 3 * * *  /home/<user>/skills-coach/infra/docker/backup.sh backup >> ~/coach-backup.log 2>&1
```

03:00 is deliberate: identity-service backs up at 02:30 to the same disk.

```sh
backup.sh verify                    # is last night's snapshot present, whole, and under 36h old?
backup.sh restore <snapshot.gz>     # confirms first; DROPS the collections it restores over
```

Nothing calls `verify` on a schedule yet, so a stopped backup is currently silent. The database
password never leaves the container: `mongodump` runs inside it and reads its own environment.

**Rollback** means redeploying an earlier digest. Every published commit keeps its `:<sha>` tag.
Data is unaffected: there are no schema migrations, and indexes are applied idempotently at boot.

**Audit** lives in the `auditEvents` collection with a TTL index (`AUDIT_RETENTION_DAYS`, default a
year).

**Search** is an index in the api's memory, built at boot from MongoDB and the guides in the image
([ADR-0030](https://maestro.fps4.nl/artifacts/art-sj157j8ncc)). There is
nothing to back up or migrate. A write through the api is searchable at once. One made by an
operator script appears at the next rebuild (`SEARCH_REBUILD_MINUTES`, default 15), or restart the
api to rebuild now. `search index built` in the api log gives the document count and how long it
took.

**The weekly model limit** (`WEEKLY_MODEL_LIMIT_USD`, unset by default,
[ADR-0035](https://maestro.fps4.nl/artifacts/art-tkrc501yq7) §7) is what one learner's model calls may
cost in an ISO week, in USD at list price. The worker posts each answer's cost beside it; the api adds them up
per learner when they are read. Past the limit a learner's new items are left out of the worker's queues until
Monday 00:00 UTC. Unset, nothing is held back. Changing it needs a restart of the api and takes effect on the
spend already posted.
