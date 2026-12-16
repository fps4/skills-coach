---
title: Exporting a learner's archive from the stopped stack
status: current
date: 2026-12-16
---

# Exporting a learner's archive from the stopped stack

skills-coach is being retired, and some of what its learners hold is still to move (stapje reads the
archive this makes). A learner downloads their archive from the Archive page, but the site is stopped
and nobody can sign in. This task makes **the same file** for an operator who names the user id, from
the database alone, and counts what else that id holds, so what moves is decided from what is there.

The task is `export:archive` (`api/src/importer/export-archive.ts`). It calls the same `exportArchive`
the Archive page's route calls, so the file is the one that route gives that learner: `kind`
`skills-coach.learner-archive`, version 1.

## What it does

```sh
export:archive --learner <user id> --out <file>     # writes the archive, mode 600
export:archive --learner <user id> --inventory      # counts what is held; writes nothing
```

- **`<user id>`** is the identity-service user id, the token's `sub`. The learner record's own id is
  accepted too.
- **`--out`** writes the archive to a file that must not exist yet, with mode 600, and prints its size
  and the count of `woordtrainer-nl` words per state: *direction 1* (still on the first direction),
  *direction 2* (the first cleared) and *mastered*, and the learner's own words of that pack, which the
  file carries whole.
- **`--inventory`** prints, per collection that holds anything under the id, the number of documents,
  and per pack where the collection has one. A part of a collection is listed beneath it as its own
  row (`drillItems (own words)`), so that row repeats documents the one above counted.
- **It refuses**, says why and writes nothing, for an id that holds nothing, a file that already
  exists, or a folder that is not there.
- **Output and logs hold counts, sizes and the user id only**: never a word, a sentence or a learner's
  text. The content is in the file, which is the operator's to keep.

The archive's shape and version are not this task's: they are `api/src/domain/schemas.ts`'s and
`domain/portable.ts`'s. The recordings' audio is not carried: the route carries it only when asked (`?audio=1`), and this
task does not ask.

## On ds1

The api image runs no npm, so the compiled task is run with `node`: `node dist/importer/export-archive.js`
takes the same arguments as `npm run export:archive --` does in a checkout. Run it **from the api image
by digest**, never by starting the stack: `compose up` would start the api and the web beside the
database.

The image must be one that holds the task: the first `publish-images` run on `main` after US-0046 was
merged. Take its digest from that run's summary (`ghcr.io/fps4/skills-coach-api@sha256:…`).

1. **Start only the database**, and look at what runs.

   ```sh
   docker start skills-coach-mongo-1
   docker ps --format '{{.Names}}'          # skills-coach-mongo-1 and nothing of this stack besides
   ```

2. **Make a folder for the files, mode 700, outside any clone of a repository.** Not `~/skills-coach`,
   which is a clone.

   ```sh
   mkdir -p -m 700 ~/skills-coach-export
   ```

3. **Find the stack's network.** List the networks the database container is on, one per line.

   ```sh
   docker inspect skills-coach-mongo-1 --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}'
   NET=<the network's name>
   ```

   If there is more than one, take the stack's own: the one on which the container carries the alias
   `skills-coach-mongo` (`docker inspect skills-coach-mongo-1 --format '{{json .NetworkSettings.Networks}}'`
   shows each network's aliases).

4. **Count first, then export**, for each learner. The task needs five settings. The secret,
   `MONGO_PASSWORD`, is handed over from the stack's own `.env` with `--env-file`, which reads the file
   literally (a `$` or a space in the password is kept as it is, which sourcing the file in a shell would
   not do) and prints nothing. The file holds the password as `MONGO_PASSWORD=<the password>`, with no
   quotes round it, and nothing else that the task would misread (no `COACH_ENV`). The other four are
   not secret and are set here, as this repository's [`compose.yml`](../../infra/docker/compose.yml)
   defaults them. **They must match the stack's**: if the stack was configured otherwise, use its values.
   Without them the task falls back to `mongodb://localhost:27018` and fails, or fails to authenticate.
   **Set no `COACH_ENV`**: the task needs no identity configuration, and a production environment
   without it is refused. `--user` makes the file the operator's own rather than the image user's.

   ```sh
   IMAGE=ghcr.io/fps4/skills-coach-api@sha256:<digest>
   run() {
     docker run --rm --network "$NET" --user "$(id -u):$(id -g)" \
       --env-file <the stack's .env> \
       -e MONGO_URI=mongodb://skills-coach-mongo:27017 \
       -e MONGO_DB=skills-coach \
       -e MONGO_USER=coach \
       -e MONGO_AUTH_SOURCE=admin \
       -v ~/skills-coach-export:/export \
       "$IMAGE" node dist/importer/export-archive.js "$@"
   }
   run --learner <user id> --inventory
   run --learner <user id> --out /export/<user id>.json
   ```

   Read the inventory and the words per state; they are the counts the architect decides from.

   **If a run is stopped by a signal** (Ctrl-C, a lost connection, a killed container) it can leave a
   partial file, mode 600. The next run refuses to overwrite it, as it refuses any file that exists, so
   delete the partial file first (`rm ~/skills-coach-export/<user id>.json`) and run again. A file left
   by a run that finished is whole; one that was stopped is not, so do not keep it.

5. **Stop the database again**, and check that nothing else changed.

   ```sh
   docker stop skills-coach-mongo-1
   docker ps --format '{{.Names}}'                       # none of this stack
   curl -s -o /dev/null -w '%{http_code}\n' https://skills-coach.fps4.nl   # 502, as before
   stat -c '%a %n' ~/skills-coach-export ~/skills-coach-export/*   # 700 for the folder, 600 for each file
   ```

The files stay in `~/skills-coach-export/` on ds1. They hold a learner's words and written work: they
are copied nowhere, committed nowhere and pasted nowhere, and they are removed when the move to stapje
is done.

## Running it elsewhere

In a checkout, against a database of your own (the compose MongoDB of `make up`, say):

```sh
cd api && npm run export:archive -- --learner <user id> --inventory
```

The tests are `api/tests/integration/export-archive.test.ts`, which runs the task against a fixture
database of invented learners, and `api/tests/unit/archive-export.test.ts`.
