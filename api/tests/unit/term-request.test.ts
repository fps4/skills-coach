/**
 * Word requests — a learner asks, a coach suggests, the learner decides (ADR-0023).
 *
 * Pinned here: the order things can happen in, and that what reaches the deck is what the learner
 * accepted — the suggestion as they edited it, minus what they left out — never the suggestion alone.
 */

import { describe, expect, it } from 'vitest';
import {
  acceptedTerm,
  chapterWordPlan,
  MAX_REQUESTED_TERMS,
  nextStatus,
  requestedTerms,
  TermRequestTransitionError,
  type TermSuggestion,
} from '../../src/domain/term-request.js';

const SUGGESTION: TermSuggestion = {
  translation: 'to disappear',
  example: 'De kat verdween achter het huis.',
  details: {
    partOfSpeech: 'verb — strong',
    forms: [
      { label: 'past', value: 'verdween, verdwenen' },
      { label: 'perfect', value: 'is verdwenen' },
    ],
    exampleTranslation: 'The cat disappeared behind the house.',
    synonyms: ['wegraken'],
    antonyms: ['verschijnen'],
    note: 'Perfect tense takes zijn.',
  },
};

describe('requestedTerms', () => {
  it('trims, collapses spaces and drops blank lines — what a pasted list looks like', () => {
    expect(requestedTerms(['  verdwijnen ', '', 'de   gewoonte', '\t'])).toEqual(['verdwijnen', 'de gewoonte']);
  });

  it('asks for a word once, however it was capitalised', () => {
    expect(requestedTerms(['Ondanks', 'ondanks', 'ONDANKS'])).toEqual(['Ondanks']);
  });

  it('stops at the limit rather than refusing the whole list', () => {
    const many = Array.from({ length: MAX_REQUESTED_TERMS + 5 }, (_, index) => `woord${index}`);
    expect(requestedTerms(many)).toHaveLength(MAX_REQUESTED_TERMS);
  });
});

describe('nextStatus', () => {
  it('moves a request through its life: asked, suggested, added', () => {
    expect(nextStatus('requested', 'suggest')).toBe('suggested');
    expect(nextStatus('suggested', 'accept')).toBe('added');
  });

  it('lets the learner ask again, or throw it away, at any point before it is added', () => {
    expect(nextStatus('suggested', 'retry')).toBe('requested');
    expect(nextStatus('discarded', 'retry')).toBe('requested');
    expect(nextStatus('requested', 'discard')).toBe('discarded');
    expect(nextStatus('suggested', 'discard')).toBe('discarded');
  });

  it('lets a coach replace a suggestion nobody has acted on yet', () => {
    expect(nextStatus('suggested', 'suggest')).toBe('suggested');
  });

  it('never accepts what has not been suggested — the learner decides on something, not on nothing', () => {
    expect(() => nextStatus('requested', 'accept')).toThrow(TermRequestTransitionError);
  });

  it('is finished once added: the word is in the deck and is edited there', () => {
    for (const action of ['suggest', 'accept', 'retry', 'discard'] as const) {
      expect(() => nextStatus('added', action)).toThrow(TermRequestTransitionError);
    }
  });

  it('does not take a suggestion for a request the learner threw away', () => {
    expect(() => nextStatus('discarded', 'suggest')).toThrow(TermRequestTransitionError);
  });
});

describe('acceptedTerm', () => {
  it('takes the suggestion whole when the learner changes nothing', () => {
    expect(acceptedTerm('verdwijnen', SUGGESTION)).toEqual({
      term: 'verdwijnen',
      translation: 'to disappear',
      example: 'De kat verdween achter het huis.',
      details: SUGGESTION.details,
    });
  });

  it('lets the learner’s edits win, field by field', () => {
    const accepted = acceptedTerm('verdwijnen', SUGGESTION, {
      translation: 'to vanish',
      details: { note: 'Like "verdwijnen" in a magic trick.' },
    });

    expect(accepted.translation).toBe('to vanish');
    expect(accepted.details?.note).toBe('Like "verdwijnen" in a magic trick.');
    expect(accepted.details?.synonyms).toEqual(['wegraken']);
  });

  it('leaves out what the learner unticked', () => {
    const accepted = acceptedTerm('verdwijnen', SUGGESTION, {}, ['antonyms', 'example', 'note']);

    expect(accepted.example).toBeUndefined();
    expect(accepted.details?.antonyms).toBeUndefined();
    expect(accepted.details?.note).toBeUndefined();
    expect(accepted.details?.forms).toHaveLength(2);
  });

  it('drops the example’s translation with the example — one without the other means nothing', () => {
    expect(acceptedTerm('verdwijnen', SUGGESTION, {}, ['example']).details?.exampleTranslation).toBeUndefined();
  });

  it('carries no empty field, and no details at all when nothing is left', () => {
    const accepted = acceptedTerm(
      'ondanks',
      { translation: 'despite', details: { synonyms: [], note: '  ', forms: [] } },
      { details: { partOfSpeech: '' } },
    );

    expect(accepted).toEqual({ term: 'ondanks', translation: 'despite' });
  });

  it('never lets the translation be taken away — it is the side that gets practised', () => {
    expect(() => acceptedTerm('ondanks', SUGGESTION, { translation: '   ' })).toThrow();
  });
});

describe('acceptedTerm with a concept card’s fields (ADR-0027)', () => {
  const CONCEPT: TermSuggestion = {
    translation: 'Matching two widget lists on a shared key.',
    hint: 'A zipper.',
    details: {
      analogy: 'Like a SQL inner join.',
      code: '\n  left JOIN right\n    USING (key)\n',
      source: 'Widgets guide · Joining',
    },
  };

  it('carries the cue, the analogy, the code and the source through', () => {
    expect(acceptedTerm('widget join', CONCEPT)).toEqual({
      term: 'widget join',
      translation: 'Matching two widget lists on a shared key.',
      hint: 'A zipper.',
      details: {
        analogy: 'Like a SQL inner join.',
        // Indentation is part of a snippet; only the blank lines around it go.
        code: '  left JOIN right\n    USING (key)',
        source: 'Widgets guide · Joining',
      },
    });
  });

  it('lets the learner leave the cue and the code off', () => {
    const accepted = acceptedTerm('widget join', CONCEPT, {}, ['hint', 'code']);
    expect(accepted.hint).toBeUndefined();
    expect(accepted.details?.code).toBeUndefined();
    expect(accepted.details?.analogy).toBe('Like a SQL inner join.');
  });
});

describe('acceptedTerm with a topic (ADR-0031)', () => {
  const suggestion = { translation: 'the meeting', group: 'work' };

  it('carries the topic the coach suggested', () => {
    expect(acceptedTerm('de vergadering', suggestion).group).toBe('work');
  });

  it('lets the learner put it somewhere else, or leave it out', () => {
    expect(acceptedTerm('de vergadering', suggestion, { group: 'Projects' }).group).toBe('Projects');
    expect(acceptedTerm('de vergadering', suggestion, {}, ['group'])).not.toHaveProperty('group');
    expect(acceptedTerm('de vergadering', suggestion, { group: '  ' })).not.toHaveProperty('group');
  });
});

describe('acceptedTerm with the topic of the chapter it came from (US-0032)', () => {
  const suggestion = { translation: 'the meeting', group: 'work' };

  it('files the word under the chapter’s topic, over the one the coach suggested', () => {
    expect(acceptedTerm('de vergadering', suggestion, {}, [], 'Chapter topic').group).toBe('Chapter topic');
  });

  it('files it there when the coach suggested no topic at all', () => {
    expect(acceptedTerm('de vergadering', { translation: 'the meeting' }, {}, [], 'Chapter topic').group).toBe(
      'Chapter topic',
    );
  });

  it('lets the learner’s own edit win over the chapter’s topic, and lets them leave it off', () => {
    expect(acceptedTerm('de vergadering', suggestion, { group: 'Projects' }, [], 'Chapter topic').group).toBe(
      'Projects',
    );
    expect(acceptedTerm('de vergadering', suggestion, {}, ['group'], 'Chapter topic')).not.toHaveProperty('group');
  });

  it('keeps the suggestion’s topic when the request came from no chapter', () => {
    expect(acceptedTerm('de vergadering', suggestion, {}, [], undefined).group).toBe('work');
  });

  it('cuts a topic to what a card can hold', () => {
    expect(acceptedTerm('de vergadering', { translation: 'x' }, {}, [], 'a'.repeat(200)).group).toHaveLength(120);
  });
});

describe('chapterWordPlan', () => {
  it('requests each word that is neither in the deck nor already requested, and counts the rest as skipped', () => {
    const plan = chapterWordPlan(['een', 'twee', 'drie', 'vier'], ['Twee'], ['VIER']);
    expect(plan).toEqual({ fresh: ['een', 'drie'], skipped: 2, remaining: 0 });
  });

  it('cleans the list as a pasted one is: spaces collapsed, blanks dropped, a word once', () => {
    const plan = chapterWordPlan(['  een ', '', 'de   twee', 'EEN'], [], []);
    expect(plan.fresh).toEqual(['een', 'de twee']);
    expect(plan.skipped).toBe(0);
  });

  it('matches a word in the deck whatever its spacing or capitals', () => {
    expect(chapterWordPlan(['de  gewoonte'], ['De gewoonte'], []).skipped).toBe(1);
  });

  it('asks for fifty at a time and says how many are left for the next call', () => {
    const words = Array.from({ length: MAX_REQUESTED_TERMS + 7 }, (_, index) => `woord${index}`);
    const plan = chapterWordPlan(words, [], []);
    expect(plan.fresh).toHaveLength(MAX_REQUESTED_TERMS);
    expect(plan.remaining).toBe(7);
    expect(plan.fresh[0]).toBe('woord0');
  });

  it('does not count a skipped word against the fifty', () => {
    const words = Array.from({ length: MAX_REQUESTED_TERMS + 3 }, (_, index) => `woord${index}`);
    const plan = chapterWordPlan(words, ['woord0', 'woord1', 'woord2'], []);
    expect(plan.fresh).toHaveLength(MAX_REQUESTED_TERMS);
    expect(plan.skipped).toBe(3);
    expect(plan.remaining).toBe(0);
  });

  it('has nothing to ask for when every word is already there', () => {
    expect(chapterWordPlan(['een'], ['een'], [])).toEqual({ fresh: [], skipped: 1, remaining: 0 });
  });
});
