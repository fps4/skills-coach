/**
 * Today's drills, as a learner works them (ADR-0036 §4, §7).
 *
 * The api is mocked: what is under test is what the page shows and sends. Each form is answered the
 * way it asks, by keyboard alone where the story says so; the verdict, the key and the line of why
 * arrive together and only after an answer; and the next drill waits for them. Invented content only.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { FixDrills } from './fix-drills';
import { getDictionary } from '@/i18n/dictionaries';
import type { FixAttemptResult, TodaysDrill, TodaysDrillsReading } from '@/lib/types';

const clientApi = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-client', () => ({
  clientApi,
  isSessionExpired: (cause: unknown) => (cause as { status?: number })?.status === 401,
  query: (params: Record<string, string | number | undefined>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
    const rendered = search.toString();
    return rendered ? `?${rendered}` : '';
  },
}));

const dictionary = getDictionary();
const t = dictionary.fixDrills;

const category = {
  packId: 'demo',
  familyId: 'word-order',
  fineCategory: 'verb-last',
  name: 'Verb last',
  status: 'open' as const,
};

const GAP: TodaysDrill = {
  drillItemId: 'demo.d1',
  stage: 1,
  category,
  prompt: { kind: 'fix', stage: 1, form: 'gap', prompt: 'Ik weet dat zij thuis ___.', fineCategory: 'verb-last' },
};
const CHOOSE: TodaysDrill = {
  drillItemId: 'demo.d2',
  stage: 1,
  category,
  prompt: {
    kind: 'fix',
    stage: 1,
    form: 'choose',
    prompt: 'Ik weet dat zij ___.',
    fineCategory: 'verb-last',
    options: ['thuis is', 'is thuis', 'thuis zijn'],
  },
};
const ORDER: TodaysDrill = {
  drillItemId: 'demo.d3',
  stage: 1,
  category,
  prompt: {
    kind: 'fix',
    stage: 1,
    form: 'order',
    prompt: 'I know that she is at home.',
    fineCategory: 'verb-last',
    bank: ['thuis', 'is', 'zij'],
  },
};
const REWRITE: TodaysDrill = {
  drillItemId: 'demo.d4',
  stage: 1,
  category,
  prompt: { kind: 'fix', stage: 1, form: 'rewrite', prompt: 'Ik weet dat zij is thuis.', fineCategory: 'verb-last' },
};

const progress: FixAttemptResult['progress'] = {
  stage: 1,
  streak: 0,
  stage1Cleared: false,
  stage2Cleared: false,
  mastered: false,
  attempts: 1,
  correct: 0,
};
const source = { original: 'Ik weet dat zij is thuis', corrected: 'Ik weet dat zij thuis is' };

function verdict(drillItemId: string, extra: Partial<FixAttemptResult>): FixAttemptResult {
  return {
    drillItemId,
    correct: false,
    overridden: false,
    expected: 'is',
    explanation: 'The verb goes to the end of a subordinate clause.',
    fineCategory: 'verb-last',
    source,
    progress,
    ...extra,
  };
}

/** The api: today's drills (in the order given), where the language is read, and what an attempt says. */
function respond(
  items: TodaysDrill[],
  attempt: (id: string, body: { given: string | string[] }) => FixAttemptResult,
  extra: {
    due?: number;
    categories?: { status: string }[];
    after?: TodaysDrill[];
    dispute?: (id: string, body: { reason: string }) => unknown;
  } = {},
) {
  let reads = 0;
  clientApi.mockImplementation(async (path: string, init?: { body?: { given: string | string[] } }) => {
    if (path.startsWith('/v1/drills/today')) {
      reads += 1;
      return { items: reads === 1 ? items : (extra.after ?? []), due: extra.due ?? items.length } satisfies TodaysDrillsReading;
    }
    if (path.startsWith('/v1/packs/')) return { pack: { packId: 'demo', contentLanguage: 'nl' } };
    if (path.startsWith('/v1/error-log/categories')) return { categories: extra.categories ?? [] };
    if (path.endsWith('/dispute')) {
      const id = path.split('/')[3] as string;
      return extra.dispute
        ? extra.dispute(id, init!.body as unknown as { reason: string })
        : { drillItemId: id, withdrawn: true };
    }
    if (path.endsWith('/attempts')) {
      const id = path.split('/')[3] as string;
      return attempt(id, init!.body!);
    }
    return {};
  });
}

const attempts = () => clientApi.mock.calls.filter(([path]) => String(path).endsWith('/attempts'));
const key = (k: string, target: Element = document.body) => fireEvent.keyDown(target, { key: k });
const mount = (packId = 'demo') => render(<FixDrills packId={packId} dictionary={dictionary} />);

/**
 * A card takes the keyboard from the document, and binds that listener in an effect, which React runs
 * after the card is already on the page (passive effects follow the paint, and on a busy machine can
 * be a while after it). A key pressed in between goes nowhere, so a test that presses a key on a card
 * it has just seen waits until the card has bound its keys — it does not press, then hope.
 */
const documentListeners = vi.spyOn(document, 'addEventListener');
const keysBound = () => waitFor(() => expect(documentListeners.mock.calls.some(([type]) => type === 'keydown')).toBe(true));

describe('Today’s drills', () => {
  beforeEach(() => {
    clientApi.mockReset();
    documentListeners.mockClear();
  });
  afterEach(cleanup);

  it('shows one drill at a time, with the place in the round and how many are left', async () => {
    respond([GAP, CHOOSE, ORDER], () => verdict('x', {}));
    mount();
    await screen.findByText('Drill 1 of 3');
    expect(screen.getByText('2 left after this one')).toBeTruthy();
    // The second drill is not on the page.
    expect(screen.queryByText(/Ik weet dat zij \./)).toBeNull();
    expect(clientApi.mock.calls[0]?.[0]).toBe('/v1/drills/today?packId=demo');
  });

  it('says when more are due than the page offers', async () => {
    respond([GAP], () => verdict('x', {}), { due: 31 });
    mount();
    await screen.findByText(/30 more are waiting/);
  });

  describe('a gap', () => {
    it('is a labelled text input with the sentence and its blank above it, and Enter checks it', async () => {
      respond([GAP], (id) => verdict(id, { correct: true, expected: 'is' }));
      mount();
      const input = (await screen.findByLabelText(t.gapLabel)) as HTMLInputElement;
      expect(input.tagName).toBe('INPUT');
      expect(input.getAttribute('type') ?? 'text').toBe('text');
      expect(screen.getByText(t.blank)).toBeTruthy();
      // The cursor is already in the box — put there by an effect, which runs just after the card shows.
      await waitFor(() => expect(document.activeElement).toBe(input));

      fireEvent.change(input, { target: { value: '  is ' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(t.right);
      expect(attempts()[0]?.[1]).toMatchObject({ method: 'POST', body: { stage: 1, given: 'is' } });
    });

    it('does not send an empty box', async () => {
      respond([GAP], (id) => verdict(id, {}));
      mount();
      const input = await screen.findByLabelText(t.gapLabel);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect((screen.getByRole('button', { name: new RegExp(t.check) }) as HTMLButtonElement).disabled).toBe(true);
      expect(attempts()).toHaveLength(0);
    });
  });

  describe('a choose', () => {
    it('is the option list, and an option answers on its number and Enter', async () => {
      respond([CHOOSE], (id) => verdict(id, { correct: true, expected: 'thuis is' }));
      mount();
      const group = await screen.findByRole('group', { name: new RegExp(t.chooseLegend) });
      const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
      expect(radios).toHaveLength(3);

      await keysBound();
      key('1');
      await waitFor(() => expect(radios[0]!.checked).toBe(true));
      key('Enter');
      await screen.findByText(t.right);
      expect(attempts()[0]?.[1]).toMatchObject({ body: { given: 'thuis is' } });
    });

    it('marks the key after a wrong pick', async () => {
      respond([CHOOSE], (id) => verdict(id, { expected: 'thuis is' }));
      mount();
      const radios = (await screen.findAllByRole('radio')) as HTMLInputElement[];
      fireEvent.click(radios[1]!);
      key('Enter');
      await screen.findByText(t.wrong);
      const list = screen.getByRole('group', { name: new RegExp(t.chooseLegend) });
      expect(within(list).getByText('thuis is').closest('label')?.className).toContain('border-success');
      expect(within(list).getByText('is thuis').closest('label')?.className).toContain('border-destructive');
    });
  });

  describe('an order', () => {
    it('is built by keyboard alone: the digits take the words, Backspace sends one back, Enter checks', async () => {
      respond([ORDER], (id) => verdict(id, { correct: true, expected: 'zij is thuis', marks: [true, true, true] }));
      mount();
      await screen.findByText('I know that she is at home.');
      const built = () => within(screen.getByRole('group', { name: t.yourOrder })).queryAllByRole('button');
      const bank = () => within(screen.getByRole('group', { name: t.wordsLegend })).queryAllByRole('button');

      await keysBound();
      key('3'); // zij
      await waitFor(() => expect(built().map((button) => button.textContent)).toEqual(['zij']));
      key('Backspace');
      await waitFor(() => expect(built()).toHaveLength(0));
      expect(bank()).toHaveLength(3);

      key('3'); // zij
      await waitFor(() => expect(built()).toHaveLength(1));
      key('1'); // the bank is now thuis, is
      await waitFor(() => expect(built()).toHaveLength(2));
      key('1'); // is
      await waitFor(() =>
        expect(built().map((button) => button.textContent?.replace(/\s*[✓✗]/, ''))).toEqual(['zij', 'thuis', 'is']),
      );
      key('Enter');
      await screen.findByText(t.right);
      expect(attempts()[0]?.[1]).toMatchObject({ body: { given: ['zij', 'thuis', 'is'] } });
    });

    it('moves a word with Enter on the focused button, so Tab and Enter are enough', async () => {
      respond([ORDER], (id) => verdict(id, {}));
      mount();
      const group = await screen.findByRole('group', { name: t.wordsLegend });
      const first = within(group).getAllByRole('button')[0] as HTMLButtonElement;
      // A button is activated by the browser on Enter or Space; here, by its click.
      fireEvent.click(first);
      expect(within(screen.getByRole('group', { name: t.yourOrder })).getAllByRole('button')).toHaveLength(1);
    });

    it('says how many words were in the right place, and marks each one', async () => {
      respond([ORDER], (id) => verdict(id, { expected: 'zij is thuis', marks: [true, false, false] }));
      mount();
      await screen.findByText('I know that she is at home.');
      const built = () => within(screen.getByRole('group', { name: t.yourOrder })).queryAllByRole('button');

      // Each key waits for the word before it to be in the answer: the bank the next digit counts in
      // is the one after the last was taken.
      await keysBound();
      key('3');
      await waitFor(() => expect(built()).toHaveLength(1));
      key('2');
      await waitFor(() => expect(built()).toHaveLength(2));
      key('1');
      await waitFor(() => expect(built()).toHaveLength(3));
      key('Enter');
      await screen.findByText('Not right: 1 of 3 words in the right place.');
    });
  });

  describe('a rewrite', () => {
    it('is a labelled text area with the wrong sentence above it', async () => {
      respond([REWRITE], (id) => verdict(id, { correct: true, expected: 'Ik weet dat zij thuis is' }));
      mount();
      const area = (await screen.findByLabelText(t.rewriteLabel)) as HTMLTextAreaElement;
      expect(area.tagName).toBe('TEXTAREA');
      const wrong = screen.getByText('Ik weet dat zij is thuis.');
      expect(wrong.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.change(area, { target: { value: 'Ik weet dat zij thuis is' } });
      fireEvent.keyDown(area, { key: 'Enter' });
      await screen.findByText(t.right);
      expect(attempts()[0]?.[1]).toMatchObject({ body: { given: 'Ik weet dat zij thuis is' } });
    });

    it('lets Shift+Enter be a new line rather than an answer', async () => {
      respond([REWRITE], (id) => verdict(id, {}));
      mount();
      const area = await screen.findByLabelText(t.rewriteLabel);
      fireEvent.change(area, { target: { value: 'x' } });
      fireEvent.keyDown(area, { key: 'Enter', shiftKey: true });
      expect(attempts()).toHaveLength(0);
    });
  });

  describe('the verdict', () => {
    it('shows right or wrong, the key and the line of why in a live region, and only then the next drill', async () => {
      respond([GAP, CHOOSE], (id) => verdict(id, { correct: false, expected: 'is', acceptedAlso: ['staat'] }));
      mount();
      const input = await screen.findByLabelText(t.gapLabel);
      // Before an answer: no verdict, no key, no why, no way to move on.
      expect(screen.queryByText(t.theKey)).toBeNull();
      expect(screen.queryByText(t.why)).toBeNull();
      expect(screen.queryByRole('button', { name: new RegExp(t.next) })).toBeNull();
      await keysBound();
      key('n');
      expect(screen.getByText('Drill 1 of 2')).toBeTruthy();

      fireEvent.change(input, { target: { value: 'zijn' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(t.wrong);

      const live = screen.getByRole('status');
      expect(live.getAttribute('aria-live')).toBe('polite');
      expect(within(live).getByText(t.wrong)).toBeTruthy();
      expect(within(live).getByText(t.theKey)).toBeTruthy();
      expect(within(live).getByText('is')).toBeTruthy();
      expect(within(live).getByText('The verb goes to the end of a subordinate clause.')).toBeTruthy();
      expect(within(live).getByText('staat')).toBeTruthy();
      expect(within(live).getByText('Ik weet dat zij thuis is')).toBeTruthy();

      // Still on the first drill, and the next waits on the learner; focus is on its button.
      expect(screen.getByText('Drill 1 of 2')).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: new RegExp(t.next) }));

      key('n');
      await screen.findByText('Drill 2 of 2');
      expect(screen.getByText(t.lastOne)).toBeTruthy();
    });

    it('offers no "accept anyway": the key was fixed when the drill was written', async () => {
      respond([GAP], (id) => verdict(id, {}));
      mount();
      const input = await screen.findByLabelText(t.gapLabel);
      fireEvent.change(input, { target: { value: 'zijn' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(t.wrong);
      expect(screen.queryByRole('button', { name: /accept anyway/i })).toBeNull();
    });
  });

  describe('marking the key wrong', () => {
    const disputes = () => clientApi.mock.calls.filter(([path]) => String(path).endsWith('/dispute'));

    /** Answers the first drill, wrongly, and lands on its verdict. */
    async function toVerdict(items: TodaysDrill[], extra: Parameters<typeof respond>[2] = {}) {
      respond(items, (id) => verdict(id, { correct: false }), extra);
      mount();
      const input = await screen.findByLabelText(t.gapLabel);
      fireEvent.change(input, { target: { value: 'zijn' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(t.wrong);
    }

    it('is offered only after a verdict, beside Next', async () => {
      respond([GAP], (id) => verdict(id, {}));
      mount();
      await screen.findByLabelText(t.gapLabel);
      expect(screen.queryByRole('button', { name: new RegExp(t.dispute) })).toBeNull();
      await keysBound();
      key('d');
      expect(screen.queryByLabelText(t.disputeLabel)).toBeNull();
    });

    it('opens a labelled reason field on the button or on D, with the cursor in it', async () => {
      await toVerdict([GAP]);
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      expect(document.activeElement).toBe(reason);
      expect(screen.getByRole('button', { name: new RegExp(t.dispute) }).getAttribute('aria-expanded')).toBe('true');
      expect(reason.getAttribute('aria-describedby')).toBeTruthy();
    });

    it('sends the reason on Enter, and says the drill is withdrawn and will not be counted', async () => {
      await toVerdict([GAP]);
      fireEvent.click(screen.getByRole('button', { name: new RegExp(t.dispute) }));
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: '  zijn is also fine here ' } });
      fireEvent.keyDown(reason, { key: 'Enter' });

      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(t.withdrawn));
      expect(disputes()[0]).toEqual([
        '/v1/drills/demo.d1/dispute',
        { method: 'POST', body: { reason: 'zijn is also fine here' } },
      ]);
      // Done: no form, no second dispute, and the way on has the cursor.
      expect(screen.queryByLabelText(t.disputeLabel)).toBeNull();
      expect(screen.queryByRole('button', { name: new RegExp(t.dispute) })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: new RegExp(t.next) })));
    });

    it('does not send an empty reason', async () => {
      await toVerdict([GAP]);
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: '   ' } });
      fireEvent.keyDown(reason, { key: 'Enter' });
      expect((screen.getByRole('button', { name: t.disputeSubmit }) as HTMLButtonElement).disabled).toBe(true);
      expect(disputes()).toHaveLength(0);
    });

    it('closes on Escape and gives the focus back to its button, sending nothing', async () => {
      await toVerdict([GAP]);
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: 'because' } });
      fireEvent.keyDown(reason, { key: 'Escape' });
      expect(screen.queryByLabelText(t.disputeLabel)).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: new RegExp(t.dispute) })));
      expect(disputes()).toHaveLength(0);
    });

    it('says when the call fails and keeps what was typed, so it can be sent again', async () => {
      let tries = 0;
      await toVerdict([GAP], {
        dispute: (id) => {
          tries += 1;
          if (tries === 1) throw { status: 500 };
          return { drillItemId: id, withdrawn: true };
        },
      });
      key('d');
      const reason = (await screen.findByLabelText(t.disputeLabel)) as HTMLInputElement;
      fireEvent.change(reason, { target: { value: 'the key is wrong' } });
      fireEvent.keyDown(reason, { key: 'Enter' });

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(t.disputeFailed);
      expect((screen.getByLabelText(t.disputeLabel) as HTMLInputElement).value).toBe('the key is wrong');
      expect(screen.getByRole('status').textContent).not.toContain(t.withdrawn);

      fireEvent.keyDown(screen.getByLabelText(t.disputeLabel), { key: 'Enter' });
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(t.withdrawn));
      expect(disputes()).toHaveLength(2);
    });

    it('takes the drill out of the round at once: the total falls, and the next is where the learner goes', async () => {
      await toVerdict([GAP, CHOOSE, ORDER]);
      expect(screen.getByText('Drill 1 of 3')).toBeTruthy();
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: 'wrong key' } });
      fireEvent.keyDown(reason, { key: 'Enter' });
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(t.withdrawn));
      expect(screen.getByText('Drill 1 of 2')).toBeTruthy();
      expect(screen.getByText('2 left after this one')).toBeTruthy();

      key('n');
      // The second is now the first of two, and the page asked for no other read to know it.
      await screen.findByText('Drill 1 of 2');
      expect(screen.getByRole('group', { name: new RegExp(t.chooseLegend) })).toBeTruthy();
      expect(clientApi.mock.calls.filter(([path]) => String(path).startsWith('/v1/drills/today'))).toHaveLength(1);
    });

    it('asks again after the last one, and the withdrawn drill is no longer in what comes back', async () => {
      await toVerdict([GAP], { after: [] });
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: 'wrong key' } });
      fireEvent.keyDown(reason, { key: 'Enter' });
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(t.withdrawn));
      key('n');
      await screen.findByText(t.finishedTitle);
    });

    it('asks the learner to sign in again when the session has gone, and keeps the reason', async () => {
      await toVerdict([GAP], {
        dispute: () => {
          throw { status: 401 };
        },
      });
      key('d');
      const reason = await screen.findByLabelText(t.disputeLabel);
      fireEvent.change(reason, { target: { value: 'wrong key' } });
      fireEvent.keyDown(reason, { key: 'Enter' });
      await screen.findByText(dictionary.common.sessionExpired);
      expect((screen.getByLabelText(t.disputeLabel) as HTMLInputElement).value).toBe('wrong key');
    });
  });

  describe('when nothing is waiting', () => {
    it('says so, and that drills are on their way while a category still needs work', async () => {
      respond([], () => verdict('x', {}), { categories: [{ status: 'open' }, { status: 'practising' }, { status: 'closed' }] });
      mount();
      await screen.findByText(t.emptyTitle);
      expect(screen.getByText(t.emptyOnTheirWay.replace('{n}', '2'))).toBeTruthy();
    });

    it('says none are coming when no category needs work', async () => {
      respond([], () => verdict('x', {}), { categories: [{ status: 'resting' }] });
      mount();
      await screen.findByText(t.emptyTitle);
      expect(screen.getByText(t.emptyNoneComing)).toBeTruthy();
    });

    it('says the learner is done after the last drill, rather than that nothing was ever there', async () => {
      respond([GAP], (id) => verdict(id, { correct: true }), { after: [] });
      mount();
      const input = await screen.findByLabelText(t.gapLabel);
      fireEvent.change(input, { target: { value: 'is' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(t.right);
      key('n');
      await screen.findByText(t.finishedTitle);
    });
  });

  it('asks the learner to sign in again when the session has gone, rather than saying something went wrong', async () => {
    clientApi.mockRejectedValue({ status: 401 });
    mount();
    await screen.findByText(dictionary.common.sessionExpired);
  });
});
