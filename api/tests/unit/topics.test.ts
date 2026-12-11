/**
 * Topics — a deck sorted by what its cards are about (ADR-0031).
 *
 * Pinned here: a card's topic is its `group`, one per card, so the topics partition the deck; the
 * list is read off the cards and ordered the way a numbered section list reads; a deck with no topics
 * offers none, and the cards without one in a deck that has some are a topic of their own, last.
 *
 * Fixtures are invented (ADR-0006).
 */

import { describe, expect, it } from 'vitest';
import {
  ALL_TOPICS,
  TOPIC_ID,
  leadFirst,
  leadingTopic,
  cardTopic,
  declaredTopicFor,
  deckTopics,
  inTopic,
  NO_TOPIC,
  topicTitle,
  undeclaredTopics,
} from '../../src/domain/topics.js';
import { initialProgress, type DrillProgress } from '../../src/domain/drill-progress.js';
import type { DrillItem } from '../../src/domain/types.js';

const card = (id: string, group?: string): DrillItem => ({
  drillItemId: id,
  packId: 'w',
  blockId: 'w.b1',
  payload: {
    kind: 'term',
    term: `term ${id}`,
    translation: `meaning ${id}`,
    ...(group === undefined ? {} : { group }),
  },
});

const sentence: DrillItem = {
  drillItemId: 's1',
  packId: 'w',
  blockId: 'w.b1',
  payload: { kind: 'word-order', sentence: 'Ik werk.', parts: ['Ik', 'werk.'], translation: 'I work.' },
};

const mastered: DrillProgress = { ...initialProgress(), stage: 2, stage1Cleared: true, mastered: true, attempts: 4 };
const cleared: DrillProgress = { ...initialProgress(), stage: 2, stage1Cleared: true, attempts: 2 };

describe('a card’s topic', () => {
  it('is its group, trimmed', () => {
    expect(cardTopic(card('1', '  Widgets  '))).toBe('Widgets');
  });

  it('is none when the group is missing or blank', () => {
    expect(cardTopic(card('1'))).toBeNull();
    expect(cardTopic(card('1', '   '))).toBeNull();
  });

  it('is none for anything that is not a card', () => {
    expect(cardTopic(sentence)).toBeNull();
  });
});

describe('filtering by topic', () => {
  it('keeps the cards of the topic named and no others', () => {
    expect(inTopic(card('1', 'Widgets'), 'Widgets')).toBe(true);
    expect(inTopic(card('2', 'Gadgets'), 'Widgets')).toBe(false);
    expect(inTopic(card('3'), 'Widgets')).toBe(false);
  });

  it('selects the cards without a topic by NO_TOPIC', () => {
    expect(inTopic(card('1'), NO_TOPIC)).toBe(true);
    expect(inTopic(card('2', 'Widgets'), NO_TOPIC)).toBe(false);
  });
});

describe('a deck’s topics', () => {
  it('partition the deck: every card counted once, the counts adding up to the deck', () => {
    const cards = [card('1', 'Widgets'), card('2', 'Widgets'), card('3', 'Gadgets')];
    const topics = deckTopics(cards, new Map([['1', mastered]]));
    expect(topics).toEqual([
      {
        id: 'Gadgets',
        title: 'Gadgets',
        summary: { total: 1, stage1Cleared: 0, stage2Unlocked: 0, mastered: 0, inProgress: 1 },
      },
      {
        id: 'Widgets',
        title: 'Widgets',
        summary: { total: 2, stage1Cleared: 1, stage2Unlocked: 0, mastered: 1, inProgress: 1 },
      },
    ]);
    expect(topics.reduce((sum, topic) => sum + topic.summary.total, 0)).toBe(cards.length);
  });

  it('count a learner’s progress only against the topic of the card it is for', () => {
    const topics = deckTopics([card('1', 'Widgets'), card('2', 'Gadgets')], new Map([['2', cleared]]));
    expect(topics.find((topic) => topic.id === 'Gadgets')?.summary).toMatchObject({
      stage1Cleared: 1,
      stage2Unlocked: 1,
    });
    expect(topics.find((topic) => topic.id === 'Widgets')?.summary).toMatchObject({ stage1Cleared: 0 });
  });

  it('are ordered as a numbered section list reads, 10 after 9', () => {
    const topics = deckTopics([card('a', '10 · Ten'), card('b', '2 · Two'), card('c', '1 · One')], new Map());
    expect(topics.map((topic) => topic.id)).toEqual(['1 · One', '2 · Two', '10 · Ten']);
  });

  it('list the cards without a topic last, untitled, when some cards have one', () => {
    const topics = deckTopics([card('1'), card('2', 'Widgets')], new Map());
    expect(topics.map((topic) => topic.id)).toEqual(['Widgets', NO_TOPIC]);
    expect(topics[1]).not.toHaveProperty('title');
  });

  it('are none at all for a deck whose cards have no topic', () => {
    expect(deckTopics([card('1'), card('2')], new Map())).toEqual([]);
    expect(deckTopics([], new Map())).toEqual([]);
  });

  it('ignore anything in scope that is not a card', () => {
    expect(deckTopics([sentence, card('1', 'Widgets')], new Map())).toEqual([
      expect.objectContaining({ id: 'Widgets', summary: expect.objectContaining({ total: 1 }) }),
    ]);
  });
});

describe('a skill’s declared topics (ADR-0032)', () => {
  const declared = [
    { id: 'basics', title: 'Basics', description: 'Joins and fan-out.', guides: ['widgets'] },
    { id: 'scale', title: 'Scale' },
    { id: 'unused', title: 'Nothing here yet' },
  ];

  it('come first, in the order the manifest lists them, with their title, line and guides', () => {
    const topics = deckTopics([card('1', 'scale'), card('2', 'basics')], new Map(), declared);
    expect(topics.map((topic) => topic.id)).toEqual(['basics', 'scale']);
    expect(topics[0]).toMatchObject({ title: 'Basics', description: 'Joins and fan-out.', guides: ['widgets'] });
    expect(topics[1]).not.toHaveProperty('guides');
  });

  it('leave out a declared topic no card is in yet', () => {
    const topics = deckTopics([card('1', 'basics')], new Map(), declared);
    expect(topics.map((topic) => topic.id)).toEqual(['basics']);
  });

  it('are followed by any undeclared label, titled by itself, then the cards without a topic', () => {
    const topics = deckTopics([card('1'), card('2', 'Mine'), card('3', 'basics')], new Map(), declared);
    expect(topics.map((topic) => [topic.id, topic.title])).toEqual([
      ['basics', 'Basics'],
      ['Mine', 'Mine'],
      [NO_TOPIC, undefined],
    ]);
  });

  it('name a card’s topic by its declared title, or by the label when undeclared', () => {
    expect(topicTitle('basics', declared)).toBe('Basics');
    expect(topicTitle('Mine', declared)).toBe('Mine');
    expect(topicTitle('basics')).toBe('basics');
  });
});

describe('publishing against declared topics', () => {
  const declared = [{ id: 'basics', title: 'Basics' }];

  it('finds a card group the skill does not declare, once each', () => {
    expect(undeclaredTopics(['basics', 'typo', 'typo', undefined, '  '], declared)).toEqual(['typo']);
  });

  it('finds nothing when the skill declares no topics — its labels are free', () => {
    expect(undeclaredTopics(['anything'], [])).toEqual([]);
  });
});

describe('moving a labelled deck onto declared ids', () => {
  const declared = [
    { id: 'data-vault', title: 'Data Vault mechanics' },
    { id: 'rdf', title: 'RDF & ontologies' },
  ];

  it('matches a label by its title, with or without a section number, regardless of case', () => {
    expect(declaredTopicFor('3 · Data Vault mechanics', declared)).toBe('data-vault');
    expect(declaredTopicFor('data vault mechanics', declared)).toBe('data-vault');
    expect(declaredTopicFor('6. RDF & ontologies', declared)).toBe('rdf');
  });

  it('keeps a label that already is an id', () => {
    expect(declaredTopicFor('rdf', declared)).toBe('rdf');
  });

  it('matches nothing it would have to guess at', () => {
    expect(declaredTopicFor('3 · Data Vault', declared)).toBeNull();
    expect(declaredTopicFor('Mine', declared)).toBeNull();
  });
});

describe('the current chapter leads practice (US-0030)', () => {
  const ids = ['a', 'b', 'c'];

  it('the leading topic is the first chapter topic that is in the deck and has a card due', () => {
    expect(leadingTopic(['b'], ids, new Set(['a', 'b']))).toBe('b');
    expect(leadingTopic(['x', 'c', 'b'], ids, new Set(['a', 'b', 'c']))).toBe('c');
  });

  it('a chapter topic with nothing due, or not in the deck, leads nothing', () => {
    expect(leadingTopic(['b'], ids, new Set(['a']))).toBeNull();
    expect(leadingTopic(['x'], ids, new Set(['x']))).toBeNull();
    expect(leadingTopic([], ids, new Set(['a']))).toBeNull();
  });

  it('the leading topic moves to the front and the others keep their order', () => {
    const topics = ids.map((id) => ({ id }));
    expect(leadFirst(topics, 'c').map((topic) => topic.id)).toEqual(['c', 'a', 'b']);
  });

  it('no lead, or one that is not a topic, leaves the order as it was', () => {
    const topics = ids.map((id) => ({ id }));
    expect(leadFirst(topics, null)).toEqual(topics);
    expect(leadFirst(topics, 'x')).toEqual(topics);
  });

  it('the whole-deck filter can be neither a label nor a declared id', () => {
    expect(ALL_TOPICS.startsWith('_')).toBe(true);
    expect(TOPIC_ID.test(ALL_TOPICS)).toBe(false);
  });
});
