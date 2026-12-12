/**
 * One sitting of a practice exam: the part under way with the runtime's clock, and the result so far (US-0035).
 *
 * The sitting is read here so a reload shows the same part with the same time left: what the runtime says, as of now.
 * Its address names its skill (`?packId=`) so the skill's tabs are there; one that does not is sent to the address that
 * does. Another learner's sitting is a `404`.
 */

import { notFound, redirect } from 'next/navigation';

import { PageShell } from '@/components/atoms';
import { PracticeExamRunner } from '@/components/practice-exam-runner';
import { ApiError, api } from '@/lib/api';
import { getDictionary } from '@/i18n/dictionaries';
import { sittingHref } from '@/lib/practice-exam';
import type { ExamSitting, Pack } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function SittingPage({
  params,
  searchParams,
}: {
  params: Promise<{ sittingId: string }>;
  searchParams: Promise<{ packId?: string }>;
}) {
  const { sittingId } = await params;
  const { packId } = await searchParams;
  const dictionary = getDictionary();

  let sitting: ExamSitting;
  try {
    sitting = (await api<{ practiceExam: ExamSitting }>(`/api/v1/practice-exams/${encodeURIComponent(sittingId)}`)).practiceExam;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) notFound();
    throw cause;
  }
  if (packId !== sitting.packId) redirect(sittingHref(sitting.practiceExamId, sitting.packId));

  const { pack } = await api<{ pack: Pack }>(`/api/v1/packs/${encodeURIComponent(sitting.packId)}`);

  return (
    <PageShell title={dictionary.practiceExam.title} tab>
      <PracticeExamRunner
        initial={sitting}
        categories={pack.errorCategories}
        contentLanguage={pack.contentLanguage}
        dictionary={dictionary}
      />
    </PageShell>
  );
}
