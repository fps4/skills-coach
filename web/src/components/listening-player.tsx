'use client';

/**
 * A listening text's player, and the text it keeps back until the learner asks (US-0026, AC-2, AC-4).
 *
 * The audio is the recording page's player (`AudioClip`): fetched when the learner presses play, held in
 * memory and let go with the page. What this adds is what listening asks of it — the speed (slowed to half
 * or three quarters, and back), playing from the start again, and every control with a name and a state in
 * words. The speed is said as text beside the buttons, and the pressed one is `aria-pressed`, so no state
 * rests on colour.
 *
 * **The text is for the ear.** The api does not send it until `?show=true`, so it is not in the page, hidden
 * by a style, until the learner presses the button: a deliberate act, announced when it is done, with the
 * text then beside the player. It can be put away again; the bytes are already here, so showing it a second
 * time asks for nothing.
 */

import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, RotateCcw } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { AudioClip } from '@/components/audio-clip';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiError, clientApi, isSessionExpired, query } from '@/lib/api-client';
import { audioPath, SPEEDS, speedLabel } from '@/lib/listening';
import { cn } from '@/lib/utils';
import type { Dictionary } from '@/i18n/dictionaries';
import type { Article } from '@/lib/types';

type TextPhase =
  | { name: 'hidden' }
  | { name: 'loading' }
  | { name: 'failed'; message: string }
  | { name: 'loaded'; body: string; shown: boolean };

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));

export function ListeningPlayer({
  articleId,
  title,
  language,
  dictionary,
  allowText = true,
}: {
  articleId: string;
  title: string;
  /** The variant of the text on screen, asked for again when the text is shown. */
  language: string;
  dictionary: Dictionary;
  /** False where the words must stay out of reach, as in a sitting of the practice exam (US-0035). */
  allowText?: boolean;
}) {
  const t = dictionary.listening;
  const [rate, setRate] = useState<number>(1);
  const [restart, setRestart] = useState(0);
  const [text, setText] = useState<TextPhase>({ name: 'hidden' });
  const textHeading = useRef<HTMLHeadingElement>(null);

  const shown = text.name === 'loaded' && text.shown;

  // The text has come: the learner is taken to it, rather than left wondering where it went.
  useEffect(() => {
    if (shown) textHeading.current?.focus();
  }, [shown]);

  const toggleText = async (): Promise<void> => {
    if (text.name === 'loaded') {
      setText({ ...text, shown: !text.shown });
      return;
    }
    setText({ name: 'loading' });
    try {
      const { article } = await clientApi<{ article: Article }>(
        `/v1/reading/${encodeURIComponent(articleId)}${query({ language, show: 'true' })}`,
      );
      setText({ name: 'loaded', body: article.body, shown: true });
    } catch (cause) {
      setText({
        name: 'failed',
        message: isSessionExpired(cause)
          ? dictionary.common.sessionExpired
          : cause instanceof ApiError && cause.status !== 404
            ? cause.message
            : t.textFailed,
      });
    }
  };

  const loadingText = text.name === 'loading';

  return (
    <div className={cn('grid gap-4', shown ? 'md:grid-cols-2' : undefined)}>
      <Card>
        <CardContent className="space-y-4 pt-5">
          <h2 className="text-lg font-semibold tracking-tight">{t.playerTitle}</h2>

          <AudioClip
            path={audioPath(articleId)}
            label={`${t.play}: ${title}`}
            dictionary={dictionary}
            rate={rate}
            restart={restart}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setRestart((count) => count + 1)}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {t.replay}
            </Button>
          </div>

          <div role="group" aria-label={t.speedGroup} className="space-y-1.5">
            <p className="text-sm text-muted-foreground" role="status">
              {fill(t.speedNow, { speed: speedLabel(rate) })}
            </p>
            <div className="flex flex-wrap gap-2">
              {SPEEDS.map((speed) => (
                <Button
                  key={speed}
                  type="button"
                  size="sm"
                  variant={rate === speed ? 'default' : 'outline'}
                  aria-pressed={rate === speed}
                  aria-label={fill(t.speedOption, { speed: speedLabel(speed) })}
                  onClick={() => setRate(speed)}
                >
                  {speedLabel(speed)}
                </Button>
              ))}
            </div>
          </div>

          {allowText ? (
            <div className="space-y-2 border-t border-border pt-4">
              {!shown ? <p className="text-sm text-muted-foreground">{t.textHidden}</p> : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => void toggleText()}
                disabled={loadingText}
                aria-expanded={shown}
                aria-controls={text.name === 'loaded' ? 'listening-text' : undefined}
              >
                {shown ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                {shown ? t.hideText : t.showText}
              </Button>
              <p role="status" className="text-sm text-muted-foreground">
                {loadingText ? t.loadingText : text.name === 'loaded' ? (text.shown ? t.textShown : t.textHiddenAgain) : null}
              </p>
              {text.name === 'failed' ? (
                <p className="text-sm text-destructive" role="alert">
                  {text.message}
                </p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {allowText && text.name === 'loaded' ? (
        <section id="listening-text" lang={language} hidden={!text.shown} aria-labelledby="listening-text-title">
          <Card>
            <CardContent className="space-y-3 pt-5">
              <h2
                id="listening-text-title"
                ref={textHeading}
                tabIndex={-1}
                className="text-lg font-semibold tracking-tight outline-none"
              >
                {t.textTitle}
              </h2>
              <div className="article-prose">
                <Markdown remarkPlugins={[remarkGfm]}>{text.body}</Markdown>
              </div>
            </CardContent>
          </Card>
        </section>
      ) : null}
    </div>
  );
}
