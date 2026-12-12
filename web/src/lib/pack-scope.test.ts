/**
 * Pack scoping (ADR-0009).
 *
 * Two things are pinned here. The URL→pack derivation, because it rests on the id format the api
 * mints (`${packId}.b${order}`) and a change there would silently un-scope the whole shell. And the
 * palette precedence, because "the pack colours the app, but never over a person's choice" is a rule
 * you cannot see by reading the component.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SURFACES,
  activeTab,
  skillTabs,
  SURFACES,
  packIcon,
  packIdFromUrl,
  packLanding,
  resolvePalette,
  visibleSurfaces,
  type PackMaterial,
} from './pack-scope';

const search = (query: string) => new URLSearchParams(query);

/** A rail context, with the parts a test does not care about defaulted. */
const context = (overrides: Partial<Parameters<(typeof SURFACES)['lessons']['href']>[0]> = {}) => ({
  currentBlockId: 'demo.b1',
  packId: 'demo',
  ...overrides,
});

/** A pack that has some of everything, so a test can zero out only what it is about. */
const material = (overrides: Partial<PackMaterial> = {}): PackMaterial => ({
  blocks: 3,
  terms: 20,
  wordOrder: 20,
  quiz: 20,
  reading: 4,
  // Zero unless a test is about them: guides bypass a manifest's `surfaces`, so a non-zero default
  // would show up in every opt-out assertion below.
  guides: 0,
  // Likewise: today's drills bypass `surfaces` too, so they are absent until a test gives the learner some.
  fix: 0,
  // And listening texts, likewise (US-0026).
  listening: 0,
  // And the practice exam a skill declares, likewise (US-0035).
  practiceExam: 0,
  ...overrides,
});

describe('packIdFromUrl', () => {
  it('reads it straight off a pack URL', () => {
    expect(packIdFromUrl('/packs/dutch-conversation-nl')).toBe('dutch-conversation-nl');
  });

  it('recovers it from a block or lesson id', () => {
    expect(packIdFromUrl('/blocks/dutch-conversation-nl.b3')).toBe('dutch-conversation-nl');
    expect(packIdFromUrl('/lessons/dutch-conversation-nl.b3.l2')).toBe('dutch-conversation-nl');
  });

  it('takes it from the drill query, which is where a drill carries its block', () => {
    expect(packIdFromUrl('/drills/words', search('blockId=demo-conversation-nl.b1'))).toBe('demo-conversation-nl');
    expect(packIdFromUrl('/flashcards', search('blockId=knowledge-graphs.b1'))).toBe('knowledge-graphs');
    expect(packIdFromUrl('/drills/sentences', search(''))).toBeNull();
  });

  it('reads it off the reading library’s query, and off an article id', () => {
    expect(packIdFromUrl('/reading', search('packId=demo-conversation-nl'))).toBe('demo-conversation-nl');
    expect(packIdFromUrl('/reading/demo-conversation-nl.rab12cd34.failover')).toBe('demo-conversation-nl');
    expect(packIdFromUrl('/reading', search(''))).toBeNull();
  });

  it('reads it off a book’s page, which names its pack in the path', () => {
    expect(packIdFromUrl('/books/demo-conversation-nl/a-textbook')).toBe('demo-conversation-nl');
  });

  // Today's drills belong to a skill rather than to a block, so the query names the pack itself.
  it('reads it off today’s drills, which name their pack and no block', () => {
    expect(packIdFromUrl('/drills/today', search('packId=demo-conversation-nl'))).toBe('demo-conversation-nl');
    expect(packIdFromUrl('/drills/today', search(''))).toBeNull();
  });

  it('reads it off the pack landing page, which names its pack in the query', () => {
    expect(packIdFromUrl('/progress', search('packId=demo-conversation-nl'))).toBe('demo-conversation-nl');
  });

  it('returns null where the URL names no pack — those surfaces stay generic', () => {
    expect(packIdFromUrl('/')).toBeNull();
    expect(packIdFromUrl('/progress', search(''))).toBeNull();
    expect(packIdFromUrl('/sessions/8f14e45f-ceea-467a-9a3f-4d2b5c9a1e77')).toBeNull();
  });

  it('refuses to guess from an id it did not mint', () => {
    // No dot: not `${packId}.b${order}`, so there is no pack to read out of it.
    expect(packIdFromUrl('/blocks/whatever')).toBeNull();
  });

  it('does not mistake a two-letter first segment for a locale', () => {
    // The interface has no locale segment any more (ADR-0025); every first segment is a route.
    expect(packIdFromUrl('/nl/packs/demo-conversation-nl')).toBeNull();
  });
});

describe('resolvePalette', () => {
  it('lets an explicit choice win over the pack', () => {
    expect(resolvePalette('violet', 'blue')).toBe('violet');
  });

  it('follows the pack when nothing is pinned', () => {
    expect(resolvePalette(null, 'blue')).toBe('blue');
  });

  it('falls back to the default when neither is usable', () => {
    expect(resolvePalette(null, undefined)).toBe('orange');
    expect(resolvePalette(null, 'chartreuse')).toBe('orange');
    // A stored value for a palette the app no longer ships must not strand the learner.
    expect(resolvePalette('sepia', 'blue')).toBe('blue');
  });
});

describe('surfaces', () => {
  it('offers every surface by default — a pack opts out, never in', () => {
    expect(DEFAULT_SURFACES).toEqual([
      'lessons',
      'guides',
      'reading',
      'listening',
      'drills:terms',
      'drills:word-order',
      'drills:fix',
      'quiz',
      'practice-exam',
    ]);
    expect(Object.keys(SURFACES).sort()).toEqual([...DEFAULT_SURFACES].sort());
  });

  // The pack is the rail item progress hangs off, so it is not an item beside the others (ADR-0018).
  it('does not carry progress as a surface — a pack lands on it', () => {
    expect(Object.keys(SURFACES)).not.toContain('progress');
    expect(packLanding('demo-conversation-nl')).toBe('/progress?packId=demo-conversation-nl');
  });

  // Every surface answers this, and nothing else in the app asks the question — a new surface is a
  // new entry here, never a branch in the rail (ADR-0019).
  it('asks each surface whether the pack has any of it', () => {
    for (const id of DEFAULT_SURFACES) {
      expect(SURFACES[id].has(material({ guides: 2, fix: 2, listening: 2, practiceExam: 4 }))).toBe(true);
    }

    expect(SURFACES.quiz.has(material({ quiz: 0 }))).toBe(false);
    expect(SURFACES['drills:terms'].has(material({ terms: 0 }))).toBe(false);
    expect(SURFACES['drills:word-order'].has(material({ wordOrder: 0 }))).toBe(false);
    expect(SURFACES.reading.has(material({ reading: 0 }))).toBe(false);
    expect(SURFACES.lessons.has(material({ blocks: 0 }))).toBe(false);
    expect(SURFACES.guides.has(material({ guides: 0 }))).toBe(false);
    expect(SURFACES['drills:fix'].has(material({ fix: 0 }))).toBe(false);
    expect(SURFACES.listening.has(material({ listening: 0 }))).toBe(false);
    // An api that does not say how many are for listening is an api with none.
    expect(SURFACES.listening.has({ ...material(), listening: undefined })).toBe(false);
    expect(SURFACES['practice-exam'].has(material({ practiceExam: 0 }))).toBe(false);
    expect(SURFACES['practice-exam'].has({ ...material(), practiceExam: undefined })).toBe(false);
  });

  it('disables everything block-scoped before the learner has a block', () => {
    const noBlock = context({ currentBlockId: null });

    expect(SURFACES.lessons.href(noBlock)).toBeNull();
    expect(SURFACES['drills:terms'].href(noBlock)).toBeNull();
    expect(SURFACES.quiz.href(noBlock)).toBeNull();
    // The pack's own landing is not block-scoped, so it stays reachable throughout.
    expect(packLanding('demo')).toBe('/progress?packId=demo');
  });

  // Reading belongs to a pack, not to a block (ADR-0017), so it opens whether or not the learner has
  // one. Whether it is there at all is `has`, above.
  it('keeps reading reachable without a block', () => {
    expect(SURFACES.reading.href(context({ currentBlockId: null }))).toBe('/reading?packId=demo');
  });
});

describe('visibleSurfaces', () => {
  it('shows everything a pack offers and has when it declares nothing', () => {
    expect(visibleSurfaces(undefined, material({ guides: 2, fix: 2, listening: 2, practiceExam: 4 }))).toEqual(DEFAULT_SURFACES);
  });

  it('honours a pack that opts out of one', () => {
    expect(visibleSurfaces(['lessons', 'drills:terms'], material())).toEqual(['lessons', 'drills:terms']);
  });

  it('renders in the platform’s order, not the order the pack listed them', () => {
    expect(visibleSurfaces(['drills:word-order', 'lessons'], material())).toEqual(['lessons', 'drills:word-order']);
  });

  // The rule that retires the dead item: a language program that never quizzes stops showing a
  // practice test without its author having to declare anything (ADR-0019).
  it('hides a surface the pack has no material for, declared or not', () => {
    expect(visibleSurfaces(undefined, material({ quiz: 0 }))).toEqual([
      'lessons',
      'reading',
      'drills:terms',
      'drills:word-order',
    ]);
    expect(visibleSurfaces(['lessons', 'quiz'], material({ quiz: 0 }))).toEqual(['lessons']);
  });

  it('leaves a pack with nothing in it yet with nothing under it', () => {
    expect(
      visibleSurfaces(
        undefined,
        material({ blocks: 0, terms: 0, wordOrder: 0, quiz: 0, reading: 0, guides: 0, fix: 0, listening: 0 }),
      ),
    ).toEqual([]);
  });

  // Packs published against ADR-0009 name it, and the api still accepts it. It moves nothing now
  // that the pack itself lands on progress, and it must not fail the pack's other surfaces with it.
  it('ignores a declared progress surface rather than choking on it', () => {
    expect(visibleSurfaces(['quiz', 'progress'], material())).toEqual(['quiz']);
    expect(visibleSurfaces(['progress'], material())).toEqual([]);
  });
});

describe('packIcon', () => {
  it('falls back rather than rendering nothing', () => {
    expect(packIcon('not-an-icon')).toBe(packIcon(undefined));
    expect(packIcon('message-circle')).not.toBe(packIcon(undefined));
  });
});

describe('skillTabs', () => {
  const skill = (overrides: Partial<Parameters<typeof skillTabs>[0]> = {}) => ({
    packId: 'demo',
    currentBlockId: 'demo.b1',
    material: material({ guides: 2, fix: 2, listening: 2, practiceExam: 4 }),
    ...overrides,
  });

  it('opens on the overview, then the surfaces the skill offers and has', () => {
    expect(skillTabs(skill()).map((tab) => tab.id)).toEqual(['overview', ...DEFAULT_SURFACES]);
    expect(skillTabs(skill())[0]?.href).toBe(packLanding('demo'));
  });

  it('leaves out a surface the skill has no material for, as the rail did (ADR-0019)', () => {
    const tabs = skillTabs(skill({ material: material({ quiz: 0, wordOrder: 0, blocks: 0, reading: 0, guides: 0, fix: 0 }) }));
    expect(tabs.map((tab) => tab.id)).toEqual(['overview', 'drills:terms']);
  });

  it('greys a tab out, rather than dropping it, when there is nothing to open yet', () => {
    const words = skillTabs(skill({ currentBlockId: null })).find((tab) => tab.id === 'drills:terms');
    expect(words?.href).toBeNull();
  });
});

describe('activeTab', () => {
  it('maps each route onto the tab it belongs to', () => {
    expect(activeTab('/progress')).toBe('overview');
    expect(activeTab('/packs/demo')).toBe('lessons');
    expect(activeTab('/blocks/demo.b1')).toBe('lessons');
    expect(activeTab('/lessons/demo.b1.l2')).toBe('lessons');
    expect(activeTab('/reading/demo.rab12cd34.x')).toBe('reading');
    expect(activeTab('/books/demo/a-textbook')).toBe('reading');
    expect(activeTab('/listening')).toBe('listening');
    expect(activeTab('/listening/demo.rab12cd34.x')).toBe('listening');
    expect(activeTab('/drills/words')).toBe('drills:terms');
    expect(activeTab('/flashcards')).toBe('drills:terms');
    expect(activeTab('/drills/sentences')).toBe('drills:word-order');
    expect(activeTab('/drills/today')).toBe('drills:fix');
    expect(activeTab('/quiz')).toBe('quiz');
  });

  it('is null outside a skill', () => {
    expect(activeTab('/')).toBeNull();
    expect(activeTab('/archive')).toBeNull();
  });
});

describe('listening', () => {
  // Present for a skill that has listening texts and for no other (ADR-0019), whatever its manifest declares:
  // it is the learner's own material, not a surface a pack opts out of.
  it('is there for a skill with listening texts, whatever its manifest declares, and absent without them', () => {
    expect(visibleSurfaces(['lessons'], material({ listening: 3 }))).toEqual(['lessons', 'listening']);
    expect(visibleSurfaces(undefined, material({ listening: 0 }))).not.toContain('listening');
    expect(visibleSurfaces(['lessons', 'reading'], material({ listening: 0 }))).toEqual(['lessons', 'reading']);
  });

  it('opens on the skill, not on a block, so it is reachable before the learner has one', () => {
    expect(SURFACES.listening.href(context({ currentBlockId: null }))).toBe('/listening?packId=demo');
  });

  it('names its skill from the list, and from a text', () => {
    expect(packIdFromUrl('/listening', search('packId=demo'))).toBe('demo');
    expect(packIdFromUrl('/listening/demo.r8f14e45f.verhuizing')).toBe('demo');
  });

  it('is a tab after reading, with its own icon and name', () => {
    const tabs = skillTabs({ packId: 'demo', currentBlockId: 'demo.b1', material: material({ listening: 1 }) });
    const ids = tabs.map((tab) => tab.id);
    expect(ids.indexOf('listening')).toBe(ids.indexOf('reading') + 1);
    expect(tabs.find((tab) => tab.id === 'listening')).toMatchObject({ labelKey: 'listening', href: '/listening?packId=demo' });
  });
});

describe('guides', () => {
  it("shows a skill's guides whatever its manifest declares — they are not a surface to opt out of", () => {
    expect(visibleSurfaces(['drills:terms'], material({ guides: 2 }))).toEqual(['guides', 'drills:terms']);
  });

  it("opens on the skill's own guide list and claims the URL for that skill", () => {
    expect(SURFACES.guides.href(context())).toBe('/guides/demo');
    expect(packIdFromUrl('/guides/demo/some-guide')).toBe('demo');
    expect(activeTab('/guides/demo/some-guide')).toBe('guides');
  });
});

describe("today's drills", () => {
  it('is a tab only for a skill whose learner has drills that fix a mistake, whatever the manifest declares', () => {
    expect(visibleSurfaces(['quiz'], material({ fix: 3 }))).toEqual(['drills:fix', 'quiz']);
    expect(visibleSurfaces(undefined, material({ fix: 0 })).includes('drills:fix')).toBe(false);
  });

  it('opens on the skill, and needs no block to open', () => {
    expect(SURFACES['drills:fix'].href(context({ currentBlockId: null, packId: 'demo' }))).toBe('/drills/today?packId=demo');
  });
});

describe('practice exam', () => {
  // Present for a skill that declares a practice exam and for no other, whatever its manifest's `surfaces` say (US-0035).
  it('is there for a skill that declares one, whatever its manifest offers, and absent otherwise', () => {
    expect(visibleSurfaces(['lessons'], material({ practiceExam: 4 }))).toEqual(['lessons', 'practice-exam']);
    expect(visibleSurfaces(undefined, material({ practiceExam: 0 }))).not.toContain('practice-exam');
  });

  it('opens on the skill and needs no block to open', () => {
    expect(SURFACES['practice-exam'].href(context({ currentBlockId: null }))).toBe('/practice-exam?packId=demo');
  });

  it('names its skill in the query, on its start page and on every sitting’s page', () => {
    expect(packIdFromUrl('/practice-exam', search('packId=demo'))).toBe('demo');
    expect(packIdFromUrl('/practice-exam/abc123', search('packId=demo'))).toBe('demo');
    expect(packIdFromUrl('/practice-exam/abc123', search(''))).toBeNull();
    expect(activeTab('/practice-exam')).toBe('practice-exam');
    expect(activeTab('/practice-exam/abc123')).toBe('practice-exam');
  });
});
