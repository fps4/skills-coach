/**
 * Listening (US-0026, ADR-0017, ADR-0019): the learner's texts for the ear.
 *
 * The library is the reading library's: a listening text is an article with `mode: listen`, so this is
 * the same list with only those, all of them whether read or not (a listening text is not a queue to
 * clear). A text whose audio is ready says how many of its questions are answered, which is asked of the
 * drills: the text carries the ids of its questions, and the block they are in is dealt what is still due.
 * A text being prepared says so and cannot be opened.
 *
 * What cannot be read is left out of the line rather than failing the page: a count that did not come is
 * a count not shown.
 */

import { redirect } from 'next/navigation';

import { PageShell } from '@/components/atoms';
import { ListeningList, type ListeningEntry } from '@/components/listening-list';
import { api, query } from '@/lib/api';
import { answeredQuestions, isPreparing, listeningTexts, questionsPath } from '@/lib/listening';
import { getDictionary } from '@/i18n/dictionaries';
import type { Article, DeckPage, Library } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function ListeningPage({ searchParams }: { searchParams: Promise<{ packId?: string }> }) {
  const { packId } = await searchParams;
  // The texts belong to a skill, so without one there is nothing to show — back to the skills.
  if (!packId) redirect('/');

  const dictionary = getDictionary();
  const t = dictionary.listening;

  const library = await api<Library>(`/api/v1/packs/${encodeURIComponent(packId)}/reading${query({ unread: 'false' })}`);
  const texts = listeningTexts(library.articles);

  // Each ready text says which questions it carries; the questions of every text of the skill share one block.
  const carried = await Promise.all(
    texts.map(async (article) => {
      if (isPreparing(article)) return null;
      try {
        return (
          (await api<{ article: Article }>(`/api/v1/reading/${encodeURIComponent(article.articleId)}`)).article.listening ?? null
        );
      } catch {
        return null;
      }
    }),
  );
  const blockId = carried.find((entry) => entry !== null)?.blockId;
  const dealt = blockId
    ? await api<DeckPage>(questionsPath(blockId)).then(
        (page) => page.items,
        () => null,
      )
    : null;

  const entries: ListeningEntry[] = texts.map((article, index) => {
    const listening = carried[index];
    if (!listening || dealt === null) return { article };
    return {
      article,
      questions: { total: listening.itemIds.length, answered: answeredQuestions(listening.itemIds, dealt).length },
    };
  });

  const ready = texts.filter((article) => !isPreparing(article)).length;

  return (
    <PageShell
      tab
      title={t.title}
      subtitle={texts.length > 0 ? `${ready} ${dictionary.common.of} ${texts.length} ${t.ready.toLowerCase()}` : t.subtitle}
    >
      <ListeningList entries={entries} dictionary={dictionary} />
    </PageShell>
  );
}
