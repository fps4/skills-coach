# architecture

skills-coach's declared layer of maestro's architecture map ([maestro ADR-0051](https://maestro.fps4.nl/artifacts/art-ze3nc7fzxv)): what skills-coach is built of, who uses it and what it talks to, written in [LikeC4](https://likec4.dev). It sits beside the code it describes, and this repository checks it.

| File | Holds |
|---|---|
| [`likec4.config.json`](likec4.config.json) | the project, named after the product: `skills-coach` |
| [`specification.c4`](specification.c4) | fps4's specification: the element kinds, the tags, the relationship kinds and the metadata keys. Copied unchanged from fps4/maestro's `architecture/`; change it there and copy it here. |
| [`model.c4`](model.c4) | the learner, the coach and the operator; the model, transcription and speech services and GHCR; identity-service as a stub; skills-coach's five containers, the modules inside the runtime api and the database, and the connections between them |
| [`views.c4`](views.c4) | the landscape (`index`), which leads into skills-coach's containers, and a view of each container that has modules (the runtime api and the database) |

**Five containers.** A container is a part of skills-coach that runs and stores on its own, and the five are the options the Container field offers its work in maestro: learner web, runtime api, worker, database and operator tasks. At most nine are allowed; a sixth is a reason to regroup, and the field's options are the architect's to change with it. What a container is made of is a module inside it: the runtime api's learner API, coach API, MCP endpoint, token verification and server, and the database's collections and its GridFS store of recordings and listening audio. A connection ends on the module it reaches, never on a container that has modules.

**What the model leaves out.** It is read from what is on `main`, not from what is planned. The shared reverse proxy that fronts the domain, the operations repository that deploys the images and the host's cron are outside this repository's code, so they are not elements; the proxy and the deploy appear only in descriptions. The transcription and speech services are modelled although the worker uses them only when `WORKER_TRANSCRIBE` and `WORKER_SPEECH` name one; their descriptions say so.

Change the model in the pull request that changes what it describes. It is read from [`infra/docker/compose.yml`](../infra/docker/compose.yml), `api/src`, `worker/src` and [`docs/guides/deployment.md`](../docs/guides/deployment.md); a connection no code shows, such as who uses what, is tagged `#curated`. What runs is observed by maestro's runtime-service, never declared here.

## Checking it

Check it and preview it with the pinned version (Node 22 or later):

```sh
npx likec4@1.61.0 validate --max-warnings 0 architecture   # what the check runs
npx likec4@1.61.0 start architecture                       # the views in a browser, live as you edit
npx likec4@1.61.0 format architecture                      # LikeC4's own layout of the source
```

**The check** is [`.github/workflows/architecture.yml`](../.github/workflows/architecture.yml). It runs on every pull request, and push to `main`, that changes this folder or the workflow: on a GitHub-hosted runner with `permissions: contents: read`, no secret and nothing private. It validates the model with the command above, then proves the check can fail: a copy of the model with an undefined kind and one that does not parse are each refused. It fails a model that does not parse, uses a kind, a tag or a relationship kind the specification does not define, has a warning, or gives two elements one id.

**The pinned version follows fps4/maestro's.** `1.61.0` is the version fps4/maestro's reusable `architecture-model.yml` pins. This repository is public, so it cannot call that workflow and runs the CLI itself; when fps4/maestro moves its pin, move it here, in the workflow and in this README, in one pull request.

**The load does not run from here.** Putting the declared layer into maestro's runtime-service runs from fps4/core-services, which reads `architecture/` from this repository on a merge to `main` ([ADR-0051](https://maestro.fps4.nl/artifacts/art-ze3nc7fzxv) §4, version 4). This repository holds no credential for it and calls nothing of maestro's.

## Observed as

No element carries `observed_as`. It names the application and environment as runtime-service names them, and nothing yet states a name under which runtime-service observes skills-coach; none is invented. Until it does, the map shows the product's elements as declared and not observed. The product's element takes `observed_as` in the pull request that learns the name.
