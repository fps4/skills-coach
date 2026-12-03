# Decisions

Skills Coach's decisions are recorded in [maestro](https://maestro.fps4.nl), as Decisions of the
product `skills-coach`, adopted at maestro's Adoption gate. They are no longer files in this
repository: the copy in maestro is the one work is held to. maestro needs a sign-in.

A new decision is proposed in maestro, where it gets the next `ADR-NNNN` of this product. A decision
is never edited once adopted: a correction is a new version of it, and a later decision supersedes or
amends it by link.

| ADR | Decision |
|---|---|
| [ADR-0001](https://maestro.fps4.nl/artifacts/art-k1rxg0twaw) | The runtime generates nothing; coaching enters through an API |
| [ADR-0002](https://maestro.fps4.nl/artifacts/art-0k4nzt24qm) | identity-service authenticates; Skills Coach authorizes |
| [ADR-0003](https://maestro.fps4.nl/artifacts/art-r0zn05qxrp) | One MongoDB for everything; logs to stdout; audit as a collection |
| [ADR-0004](https://maestro.fps4.nl/artifacts/art-k3kayyraxs) | Skills enter through a pack contract; lessons are ordered typed sections |
| [ADR-0005](https://maestro.fps4.nl/artifacts/art-t0zfejgy5e) | UI language and content language are separate and never conflated — interface-language part superseded by ADR-0025 |
| [ADR-0006](https://maestro.fps4.nl/artifacts/art-69vqf82kdw) | Training content and learner data never enter the repository |
| [ADR-0007](https://maestro.fps4.nl/artifacts/art-kgaqk3epdp) | One token theme, two independent axes |
| [ADR-0008](https://maestro.fps4.nl/artifacts/art-t2qgkftbmq) | A pack's manifest is product; its blocks are content |
| [ADR-0009](https://maestro.fps4.nl/artifacts/art-p6bqf3xb15) | A pack declares how it presents itself; the viewer resolves it |
| [ADR-0010](https://maestro.fps4.nl/artifacts/art-mbyk14510q) | MCP is a second transport over the same services, hand-written |
| [ADR-0011](https://maestro.fps4.nl/artifacts/art-r2zf7bhv7b) | Sessions renew where cookies can be written |
| [ADR-0012](https://maestro.fps4.nl/artifacts/art-3e10mq73dt) | A learner may add to their own deck |
| [ADR-0013](https://maestro.fps4.nl/artifacts/art-zd5n50hxe8) | Nightly backups run from the host, not the pipeline |
| [ADR-0014](https://maestro.fps4.nl/artifacts/art-xs9jprraf6) | An authored answer key may write the error log |
| [ADR-0015](https://maestro.fps4.nl/artifacts/art-brx6m1sth4) | A block may be owned by a learner |
| [ADR-0016](0016-the-reference-library-ships-with-the-code.md) | ~~The reference library ships with the code~~ — superseded by ADR-0028; not adopted in maestro, so its file stays here |
| [ADR-0017](https://maestro.fps4.nl/artifacts/art-vt9f6r3q03) | Reading material is personalized parallel text, and the interface language selects the variant — variant selection amended by ADR-0025 |
| [ADR-0018](0018-the-rail-is-packs-one-level-deep.md) | ~~The rail is packs, one level deep; a pack lands on its progress~~ — superseded by ADR-0021; not adopted in maestro, so its file stays here |
| [ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0) | A surface appears when the pack has material for it |
| [ADR-0020](https://maestro.fps4.nl/artifacts/art-fdst38c2hy) | A learner can take their progress with them |
| [ADR-0021](https://maestro.fps4.nl/artifacts/art-qvnk9275y0) | The menu is folders of skills; a skill's surfaces are its tabs — amended by ADR-0024 |
| [ADR-0022](https://maestro.fps4.nl/artifacts/art-cbjc8mjx0h) | A skill can be only a deck or only a library, and a programme's can be forked out of it |
| [ADR-0023](https://maestro.fps4.nl/artifacts/art-n783dnmv51) | A coach fills in a word the learner asked for; the learner decides what reaches the deck |
| [ADR-0024](https://maestro.fps4.nl/artifacts/art-th01aavge1) | A skill is added from the library, and the start page is the menu — amends ADR-0021 |
| [ADR-0025](https://maestro.fps4.nl/artifacts/art-dbxsm38th5) | The interface is English only — supersedes the interface-language part of ADR-0005 |
| [ADR-0026](https://maestro.fps4.nl/artifacts/art-qedcq2y777) | A skill is written in one language |
| [ADR-0027](https://maestro.fps4.nl/artifacts/art-ayah48kv09) | Flashcards are one engine with two ways of answering |
| [ADR-0028](https://maestro.fps4.nl/artifacts/art-2j4vq6kvjf) | The wiki is removed — supersedes ADR-0016 |
| [ADR-0029](https://maestro.fps4.nl/artifacts/art-qr80nvm7ad) | A skill is a folder, and its guides ship with it |
| [ADR-0030](https://maestro.fps4.nl/artifacts/art-sj157j8ncc) | Search is lexical, in-process, and derived — not a vector database |
| [ADR-0031](https://maestro.fps4.nl/artifacts/art-x96hvpj8sa) | A deck is practised by topic, and a card's topic is its group |
| [ADR-0032](https://maestro.fps4.nl/artifacts/art-wv9jymw50p) | A skill declares its topics, and a topic links the guides it is practised from |
| [ADR-0033](https://maestro.fps4.nl/artifacts/art-7rt63cqhhk) | A learner files their own words by topic; a coach sees only the declared ones |
| [ADR-0034](https://maestro.fps4.nl/artifacts/art-tyh1vbm75s) | A worker beside the runtime fills in the words learners ask for |

The text each decision had here, up to the day it moved, is in this repository's history (commit `003161c`).
