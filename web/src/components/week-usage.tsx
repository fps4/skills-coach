/**
 * What the models cost the learner this week, and the limit (ADR-0035 §7).
 *
 * It is a plain account of the week, not a score: the cost at list price, the weekly limit when one
 * is configured, and — once the limit is passed — why new work is waiting and when it stops. With no
 * limit there is no limit line and no bar, because a bar against nothing would say something untrue.
 */

import { Gauge } from 'lucide-react';

import { Meter, Pill, Stat } from '@/components/atoms';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Dictionary } from '@/i18n/dictionaries';
import { formatUsd, formatWeekTurn } from '@/lib/usage';
import type { WeekUsage } from '@/lib/types';

export function WeekUsageCard({ usage, dictionary }: { usage: WeekUsage; dictionary: Dictionary }) {
  const t = dictionary.usage;
  const { limitUsd } = usage;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Gauge className="h-4 w-4 text-primary" aria-hidden />
          {t.title}
        </CardTitle>
        <p className="max-w-prose text-sm text-muted-foreground">{t.intro}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Stat value={formatUsd(usage.costUsd)} label={t.cost} />
          {limitUsd !== null ? <Stat value={formatUsd(limitUsd)} label={t.limit} /> : null}
        </div>

        {limitUsd !== null ? (
          <div className="space-y-1.5">
            <p className="text-sm tabular-nums text-muted-foreground">
              {t.of.replace('{cost}', formatUsd(usage.costUsd)).replace('{limit}', formatUsd(limitUsd))}
            </p>
            <Meter value={usage.costUsd} total={limitUsd} tone={usage.overLimit ? 'muted' : 'primary'} />
          </div>
        ) : null}

        {usage.overLimit ? (
          <div role="status" className="space-y-1 border-t border-border/60 pt-3 text-sm">
            <Pill tone="primary">{t.overLimit}</Pill>
            <p className="text-muted-foreground">{t.overLimitHint.replace('{when}', formatWeekTurn(usage.to))}</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
