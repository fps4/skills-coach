---
title: Today's drills
surface: drills:fix
status: built
---

# Today's drills

| | |
|---|---|
| **Surface key** | `drills:fix` — not declarable: a skill whose learner has such drills shows it, as the guides are shown |
| **Route** | `/drills/today?packId=…` (without `packId`: every skill's drills) |
| **Capability** | `drill:practice` (the drills), `progress:read` (the empty page's read of the categories) |
| **Appears when** | the learner has at least one drill that fixes a mistake in the skill (`decks.fix.total` of `GET /progress`; [ADR-0019](https://maestro.fps4.nl/artifacts/art-tvhp7jkdn0)) |
| **Decides** | `drillState` for `fix` items and `attempts` rows, through the attempt route of the other drills |

The drills of the learner's own mistakes ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21)
§4, §7): which are waiting is the api's rule (`GET /drills/today`); this page shows them one at a
time, takes an answer in the form each asks for, and shows the verdict. It judges nothing: what the
learner gave goes to `POST /drills/:drillItemId/attempts` and what comes back is what is shown.

## The four forms

| Form | The learner sees | The learner gives | Sent as `given` |
|---|---|---|---|
| `gap` | the sentence with its blank, and a labelled text input | the words that fill the gap | the text, trimmed |
| `choose` | the sentence and the option list of the practice test (radio group) | one option | the option's text |
| `order` | the meaning, an empty sentence and the bank of words, as the sentence puzzle has them | the words, taken into the sentence in order | the words, in the order built |
| `rewrite` | the wrong sentence, and a labelled text area below it | the corrected sentence | the text, trimmed |

An empty answer is not sent: Check stays off until there is text, an option or a word.

## The screen

- **One drill at a time**, with *Drill 2 of 7* and *5 left after this one* (or *This is the last one*),
  the form, and the category it is for. When more were due than the twenty offered, the line says how many wait.
- **After an answer** the page shows, together, the verdict (right, wrong, or for an order how many
  words were in the right place), the key (and the other accepted answers when it was wrong), the line
  of why and the sentence the mistake came from. Only then does *Next drill* appear; the key is not in
  the page before that.
- **After the last drill** the page asks again: more may have been due than the twenty. If none are, it
  says *That is all for today*.
- **No drills waiting**: it says so and whether drills are on their way: *on their way* while any of
  the learner's categories is Open or Practising (read from `GET /error-log/categories`), and *none
  coming* when none needs work.
- **No override here.** A drill's key is fixed when it is written; there is no "accept anyway". What
  the learner can do is say the key is wrong (below).

## Marking a key wrong

After a verdict, *The key is wrong* sits beside *Next drill*. It opens one labelled line, *Why is the key
wrong?* (1 to 300 characters; Check stays off while it is empty), and *Withdraw this drill* sends it to
`POST /drills/:drillItemId/dispute` ([ADR-0036](https://maestro.fps4.nl/artifacts/art-fekbj4ca21) §8).

- **It is withdrawn at once.** The page says *Withdrawn. This drill will not be counted…* in the live
  region, the round's total drops by one, and *Next drill* (which takes the focus) goes on to the next. A
  drill the api no longer offers is not in the next read.
- **A failed call says so** in an alert on the field, and keeps what was typed, so it can be sent again.
  A session that ended is the sign-in prompt of the page, with the reason kept.
- It is a record for the coach, not a score of anyone.

## Keyboard and assistive technology

Every action works by keyboard alone, and every action has a key, shown on its button:

| Key | Does | When |
|---|---|---|
| `Enter` | checks | in a gap or a rewrite box, or anywhere once an option or a word is chosen (`Shift`+`Enter` is a new line in a rewrite) |
| `1`–`9` | takes the nth word of the bank into the sentence; picks the nth option | `order`, `choose` |
| `Backspace`, `U` | sends the last word of the sentence back | `order` |
| `C` | clears the sentence | `order` |
| `N`, `Enter` | next drill | after a verdict |
| `D` | opens the form that marks the key wrong | after a verdict, until it is withdrawn |
| `Enter`, `Escape` | sends the reason, closes the form | in the reason field |

The words are buttons too, so `Tab` and `Enter` or `Space` build a sentence without the digits; a word
in the sentence is a button that sends it back. A key is ignored while a text field is being typed in,
with `Ctrl`, `⌘` or `Alt`, and on a focused button (which activates itself). The map is
`web/src/lib/fix-drills.ts` and is tested as rules.

Every field has a visible label; the gap's blank is read out as *blank*. The verdict, the key and the
line of why are in one polite live region that is in the page before the answer, so they are read when
they arrive; focus then moves to *Next drill*. After a verdict an option and a word carry a tick or a cross, so the verdict is not
colour alone.

## Deliberate refusals

- It never grades. The key and its variants stay on the server until an answer is in.
- It never counts a drill twice in a day: the api leaves an answered drill out of the next read.
- It shows no score of the person. The verdict is of the answer.
