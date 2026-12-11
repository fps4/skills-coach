/**
 * A recorded answer: the transcript, its correction and the reply, with players for the reply and the
 * learner's own recording while it is kept (ADR-0035 §4, §9; US-0019).
 *
 * The recording says which prompt it answered, by id. The words of the prompt and the skill's fine
 * categories are read from the lesson or the article and its pack. If either has gone — a lesson
 * published again, a pack removed — the page still shows what was said and what came back, without
 * the prompt's words and with a mistake's category left as its id, rather than failing the whole page.
 */

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

import { PageShell } from '@/components/atoms';
import { RecordingView } from '@/components/recording-view';
import { api } from '@/lib/api';
import { getDictionary } from '@/i18n/dictionaries';
import type { Article, Lesson, Pack, Recording } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** What the prompt said and which skill it belongs to; nothing when the lesson or article cannot be read. */
async function promptOf(recording: Recording): Promise<{ text?: string; packId?: string; language?: string }> {
  try {
    if (recording.prompt.kind === 'lesson') {
      const { lesson } = await api<{ lesson: Lesson }>(`/api/v1/lessons/${recording.prompt.lessonId}`);
      const sectionId = recording.prompt.sectionId;
      const section = lesson.sections.find((entry) => entry.id === sectionId);
      return { text: section?.kind === 'speak' ? section.prompt : undefined, packId: lesson.packId };
    }
    const { article } = await api<{ article: Article }>(`/api/v1/reading/${recording.prompt.articleId}`);
    const questionId = recording.prompt.questionId;
    return {
      text: article.questions.find((question) => question.id === questionId)?.prompt,
      packId: article.packId,
      language: article.language,
    };
  } catch {
    return {};
  }
}

export default async function RecordingPage({ params }: { params: Promise<{ recordingId: string }> }) {
  const { recordingId } = await params;
  const dictionary = getDictionary();
  const t = dictionary.recording;

  const { recording } = await api<{ recording: Recording }>(`/api/v1/recordings/${recordingId}`);
  const prompt = await promptOf(recording);
  const pack = prompt.packId
    ? await api<{ pack: Pack }>(`/api/v1/packs/${prompt.packId}`)
        .then((result) => result.pack)
        .catch(() => null)
    : null;

  const origin =
    recording.prompt.kind === 'lesson'
      ? { href: `/lessons/${recording.prompt.lessonId}`, label: t.backToLesson }
      : { href: `/reading/${recording.prompt.articleId}`, label: t.backToArticle };

  return (
    <PageShell
      title={t.title}
      back={
        <Link
          href={origin.href}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {origin.label}
        </Link>
      }
    >
      <RecordingView
        recording={recording}
        promptText={prompt.text}
        categories={pack?.errorCategories ?? []}
        contentLanguage={pack?.contentLanguage ?? prompt.language ?? 'und'}
        renderedAt={Date.now()}
        dictionary={dictionary}
      />
    </PageShell>
  );
}
