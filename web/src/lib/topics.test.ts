import { describe, expect, it } from 'vitest';

import {
  ALL_TOPICS,
  allTopicsHref,
  selectedTopic,
  topicParams,
  cardTopicTitle,
  NO_TOPIC,
  topicChoices,
  topicHref,
  topicIdFor,
  topicsOfGuide,
  topicTitle,
  type TopicSummary,
} from './topics';

describe('topicHref', () => {
  it('opens the whole deck without a topic', () => {
    expect(topicHref('kg.b1')).toBe('/flashcards?blockId=kg.b1');
  });

  it('carries the topic, encoded, so a title with spaces and symbols survives the address', () => {
    const href = topicHref('kg.b1', '3 · Data Vault & PIT');
    expect(new URL(href, 'https://x.invalid').searchParams.get('topic')).toBe('3 · Data Vault & PIT');
  });

  it('carries learn mode when a tile asks for it', () => {
    expect(topicHref('kg.b1', NO_TOPIC, 'learn')).toBe('/flashcards?blockId=kg.b1&topic=_none&mode=learn');
  });
});

describe('topicTitle', () => {
  it('is the topic’s own title, or the interface’s word for the cards without one', () => {
    expect(topicTitle({ title: 'Basics' }, 'No topic')).toBe('Basics');
    expect(topicTitle({}, 'No topic')).toBe('No topic');
  });
});

const summary = { total: 1, stage1Cleared: 0, stage2Unlocked: 0, mastered: 0, inProgress: 1 };
const TOPICS: TopicSummary[] = [
  { id: 'vault', title: 'Data Vault mechanics', guides: ['data-vault'], summary },
  { id: 'layers', title: 'Layers & history', guides: ['modelling', 'data-vault'], summary },
  { id: 'Mine', title: 'Mine', summary },
];

describe('cardTopicTitle', () => {
  it('reads a declared id as its title, and any other label as written', () => {
    expect(cardTopicTitle('vault', TOPICS)).toBe('Data Vault mechanics');
    expect(cardTopicTitle('3 · Old label', TOPICS)).toBe('3 · Old label');
  });
});

describe('topicsOfGuide', () => {
  it('finds the topics practised from a guide, in the deck’s order', () => {
    expect(topicsOfGuide(TOPICS, 'data-vault').map((topic) => topic.id)).toEqual(['vault', 'layers']);
    expect(topicsOfGuide(TOPICS, 'nothing')).toEqual([]);
  });
});

const DECLARED = [
  { id: 'work', title: 'Work & meetings' },
  { id: 'home', title: 'Home & housing' },
];

describe('topicIdFor', () => {
  it('stores a declared topic by its id, whether its id or its title was typed', () => {
    expect(topicIdFor('work', DECLARED)).toBe('work');
    expect(topicIdFor('  home & HOUSING ', DECLARED)).toBe('home');
  });

  it('keeps a learner’s own label as typed, and blank as no topic', () => {
    expect(topicIdFor(' My street ', DECLARED)).toBe('My street');
    expect(topicIdFor('   ', DECLARED)).toBeUndefined();
  });
});

describe('topicChoices', () => {
  it('offers the declared topics in order, then the learner’s own labels, each once', () => {
    expect(topicChoices(DECLARED, ['work', 'Verbs', undefined, 'Café', 'Verbs'])).toEqual([
      'Work & meetings',
      'Home & housing',
      'Café',
      'Verbs',
    ]);
  });
});

describe('the current chapter leads the flashcards (US-0030)', () => {
  it('asks to be led only when the address names no topic and the deck was not opened on a card', () => {
    expect(topicParams(undefined, false)).toEqual({ lead: 'true' });
    expect(topicParams(undefined, true)).toEqual({});
  });

  it('never leads away from a topic the learner named, or from the whole deck', () => {
    expect(topicParams('1 · Basics', false)).toEqual({ topic: '1 · Basics' });
    expect(topicParams(ALL_TOPICS, false)).toEqual({ topic: ALL_TOPICS });
  });

  it('the select shows the address’s topic, else the one the deck opened on, else the whole deck', () => {
    expect(selectedTopic('1 · Basics', '10 · Scale')).toBe('1 · Basics');
    expect(selectedTopic(undefined, '10 · Scale')).toBe('10 · Scale');
    expect(selectedTopic(undefined, undefined)).toBe('');
    expect(selectedTopic(ALL_TOPICS, '10 · Scale')).toBe('');
  });

  it('“All topics” links to the whole deck by name, keeping learn mode', () => {
    expect(allTopicsHref('kg.b1')).toBe('/flashcards?blockId=kg.b1&topic=_all');
    expect(allTopicsHref('kg.b1', 'learn')).toBe('/flashcards?blockId=kg.b1&topic=_all&mode=learn');
  });
});
