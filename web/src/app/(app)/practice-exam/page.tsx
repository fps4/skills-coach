/**
 * A skill's practice exam: its parts with their times, and the start (US-0035, ADR-0035 §1, §4).
 *
 * Names its skill in the query (`?packId=`), as the listening list does, so the skill's tabs are there. A skill that
 * declares no practice exam has none to offer, and the page says so.
 */

import { notFound, redirect } from 'next/navigation';

import { PageShell } from '@/components/atoms';
import { PracticeExamStart } from '@/components/practice-exam-start';
import { ApiError, api } from '@/lib/api';
import { getDictionary } from '@/i18n/dictionaries';
import type { ExamSittingSummary, Pack } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function PracticeExamPage({ searchParams }: { searchParams: Promise<{ packId?: string }> }) {
  const { packId } = await searchParams;
  if (!packId) redirect('/');

  const dictionary = getDictionary();
  const t = dictionary.practiceExam;

  let pack: Pack;
  try {
    pack = (await api<{ pack: Pack }>(`/api/v1/packs/${encodeURIComponent(packId)}`)).pack;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) notFound();
    throw cause;
  }

  // Soft: without the list the page still offers the start, and a refusal names the sitting under way.
  const sittings = await api<{ practiceExams: ExamSittingSummary[] }>(
    `/api/v1/practice-exams?packId=${encodeURIComponent(packId)}&limit=20`,
  ).then(
    (page) => page.practiceExams,
    () => [] as ExamSittingSummary[],
  );

  return (
    <PageShell title={t.title} subtitle={t.subtitle} tab>
      {pack.practiceExam ? (
        <PracticeExamStart packId={packId} declaration={pack.practiceExam} sittings={sittings} dictionary={dictionary} />
      ) : (
        <p className="text-sm text-muted-foreground">{t.noExam}</p>
      )}
    </PageShell>
  );
}
