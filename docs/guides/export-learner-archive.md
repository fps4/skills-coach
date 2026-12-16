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

3. **Find the stack's network and load the database's credentials from the stack's own `.env`** into
   this shell. The values are passed on by name and are never printed or typed.

   ```sh
   NET=$(docker inspect skills-coach-mongo-1 --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}')
   set -a; . <the stack's .env>; set +a
   IMAGE=ghcr.io/fps4/skills-coach-api@sha256:<digest>
   ```

   The task needs `MONGO_URI` (without credentials, naming the database container by its alias on that
   network: `mongodb://skills-coach-mongo:27017` in [`compose.yml`](../../infra/docker/compose.yml)),
   `MONGO_DB`, `MONGO_USER`, `MONGO_PASSWORD` and `MONGO_AUTH_SOURCE`. **Set no `COACH_ENV`**: the task
   needs no identity configuration, and a production environment without it is refused.

4. **Count first, then export**, for each learner. `--user` makes the file the operator's own rather
   than the image user's.

   ```sh
   run() {
     docker run --rm --network "$NET" --user "$(id -u):$(id -g)" \
       -e MONGO_URI -e MONGO_DB -e MONGO_USER -e MONGO_PASSWORD -e MONGO_AUTH_SOURCE \
       -v ~/skills-coach-export:/export \
       "$IMAGE" node dist/importer/export-archive.js "$@"
   }
   run --learner <user id> --inventory
   run --learner <user id> --out /export/<user id>.json
   ```

   Read the inventory and the words per state; they are the counts the architect decides from.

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
