'use client';

/**
 * A recorded answer's page: what the learner said, what was wrong in it, and the reply
 * (ADR-0035 §4, §9, §11; ADR-0036 §9).
 *
 * It says on every recording that pronunciation is not judged. Below that, in the order the work is
 * done: the recording itself with when it will be deleted (or that it was), the transcript, the
 * correction — mistakes by their fine category through the same `CorrectionView` writing uses, slips
 * apart in `SlipView` — and the reply with its own player. Each part says so while it is not there
 * yet, and the status line says where the whole stands: waiting, late, held for the weekly limit, or
 * analysed (`recordingState`, which is where the rule lives). While an analysis may still arrive the
 * page looks again every half minute and the status line is a live region, so a change is announced.
 *
 * The clock the page reasons with starts as the server's, so the first render on the server and in the
 * browser agree, and ticks on after that.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Clock } from 'lucide-react';

import { AudioClip } from './audio-clip';
import { CorrectionView, SlipView } from './correction-view';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDate } from '@/lib/text';
import {
  formatLength,
  isAwaitingAnalysis,
  ownAudioPath,
  recordingState,
  replyAudioPath,
  type RecordingState,
} from '@/lib/recordings';
import type { Dictionary } from '@/i18n/dictionaries';
import type { Pack, Recording } from '@/lib/types';

/** How often the page asks the clock, and the server, whether the analysis has come. */
const LOOK_AGAIN_MS = 30_000;

interface Props {
  recording: Recording;
  /** The words of the prompt the learner answered; absent when the lesson or article is gone. */
  promptText?: string;
  /** The skill's error families and the fine categories under them; empty when the skill cannot be read. */
  categories: Pack['errorCategories'];
  /** The language the answer was spoken in. */
  contentLanguage: string;
  /** The server's clock when it rendered the page, in epoch milliseconds. */
  renderedAt: number;
  dictionary: Dictionary;
}

export function RecordingView({ recording, promptText, categories, contentLanguage, renderedAt, dictionary }: Props) {
  const t = dictionary.recording;
  const router = useRouter();
  const [now, setNow] = useState(renderedAt);

  const awaiting = isAwaitingAnalysis(recording);
  useEffect(() => {
    if (!awaiting) return;
    const handle = window.setInterval(() => {
      setNow(Date.now());
      router.refresh();
    }, LOOK_AGAIN_MS);
    return () => window.clearInterval(handle);
  }, [awaiting, router]);

  const state = recordingState(recording, now);
  const status = statusText(state, t);
  const { transcript, correction, reply } = recording;

  return (
    <div className="space-y-5">
      <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">{t.pronunciationNotJudged}</p>

      <Card className={state === 'analysed' ? undefined : 'border-primary/40'}>
        <CardContent className="space-y-3 pt-5">
          <div role="status">
            <p
              className={
                state === 'analysed'
                  ? 'flex items-center gap-1.5 text-sm font-medium text-success'
                  : 'flex items-center gap-1.5 text-sm font-medium text-primary'
              }
            >
              {state === 'analysed' ? null : <Clock className="h-4 w-4" aria-hidden="true" />}
              <span className="sr-only">{t.status}: </span>
              {status.title}
            </p>
            {status.hint ? <p className="mt-1 text-sm text-muted-foreground">{status.hint}</p> : null}
          </div>

          {promptText ? (
            <div>
              <p className="text-xs text-muted-foreground">{t.prompt}</p>
              <p lang={contentLanguage}>{promptText}</p>
            </div>
          ) : null}

          <p className="text-xs text-muted-foreground">
            {t.recordedOn} {formatDate(recording.createdAt)} · {t.length} {formatLength(recording.durationSeconds)}
          </p>
        </CardContent>
      </Card>

      <section aria-labelledby="recording-audio-title" className="space-y-2">
        <h2 id="recording-audio-title" className="text-base font-semibold tracking-tight">
          {t.yourRecording}
        </h2>
        {recording.audioKept ? (
          <>
            <AudioClip
              path={ownAudioPath(recording.recordingId)}
              mediaType={recording.mediaType}
              label={t.playRecording}
              dictionary={dictionary}
            />
            {recording.keptUntil ? (
              <p className="text-sm text-muted-foreground">{t.keptUntil.replace('{date}', formatDate(recording.keptUntil))}</p>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{recording.analysedAt ? t.deleted : t.deletedUnanalysed}</p>
        )}
      </section>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t.transcriptTitle}</CardTitle>
          {transcript ? <p className="text-sm text-muted-foreground">{t.transcriptHint}</p> : null}
        </CardHeader>
        <CardContent>
          {transcript ? (
            <p className="whitespace-pre-wrap" lang={contentLanguage}>
              {transcript.text}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t.noTranscript}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t.correctionTitle}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {!correction ? (
            <p className="text-sm text-muted-foreground">{t.noCorrection}</p>
          ) : (
            <>
              <section aria-labelledby="recording-mistakes-title">
                <h3 id="recording-mistakes-title" className="mb-3 text-sm font-semibold">
                  {t.mistakesTitle}
                </h3>
                {correction.items.length === 0 ? (
                  <p className="text-sm text-success">{t.noMistakes}</p>
                ) : (
                  <ul className="space-y-5">
                    {correction.items.map((item, index) => (
                      <li key={index} className="border-b border-border/60 pb-4 last:border-0 last:pb-0">
                        <CorrectionView
                          item={item}
                          categories={categories}
                          contentLanguage={contentLanguage}
                          dictionary={dictionary}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {correction.slips.length > 0 ? (
                <section aria-labelledby="recording-slips-title" className="border-t border-border pt-4">
                  <h3 id="recording-slips-title" className="text-sm font-semibold">
                    {t.slipsTitle}
                  </h3>
                  <p className="mb-3 mt-1 text-sm text-muted-foreground">{t.slipsHint}</p>
                  <ul className="space-y-4">
                    {correction.slips.map((slip, index) => (
                      <li key={index}>
                        <SlipView slip={slip} contentLanguage={contentLanguage} dictionary={dictionary} />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {correction.note ? (
                <p className="border-t border-border pt-4 text-sm">
                  <span className="font-medium">{t.note}: </span>
                  {correction.note}
                </p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t.replyTitle}</CardTitle>
          {reply ? <p className="text-sm text-muted-foreground">{t.replyHint}</p> : null}
        </CardHeader>
        <CardContent className="space-y-3">
          {reply ? (
            <>
              <p className="whitespace-pre-wrap" lang={contentLanguage}>
                {reply.text}
              </p>
              {!reply.hasAudio ? (
                <p className="text-sm text-muted-foreground">{t.replyTextOnly}</p>
              ) : reply.audioKept && reply.mediaType ? (
                <AudioClip
                  path={replyAudioPath(recording.recordingId)}
                  mediaType={reply.mediaType}
                  label={t.playReply}
                  dictionary={dictionary}
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t.replyAudioDeleted}</p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t.noReply}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function statusText(state: RecordingState, t: Dictionary['recording']): { title: string; hint?: string } {
  switch (state) {
    case 'waiting':
      return { title: t.waiting, hint: t.waitingHint };
    case 'late':
      return { title: t.late, hint: t.lateHint };
    case 'weekly-limit':
      return { title: t.weeklyLimit, hint: t.weeklyLimitHint };
    case 'analysed':
      return { title: t.analysed };
  }
}
