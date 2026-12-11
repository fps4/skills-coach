import { getDictionary } from '@/i18n/dictionaries';
import { FixDrills } from '@/components/fix-drills';

export const dynamic = 'force-dynamic';

/** Today's drills (ADR-0036 §7): `?packId` narrows them to one skill, none shows every skill's. */
export default async function TodaysDrillsPage({ searchParams }: { searchParams: Promise<{ packId?: string }> }) {
  const { packId } = await searchParams;
  return <FixDrills packId={packId || undefined} dictionary={getDictionary()} />;
}
