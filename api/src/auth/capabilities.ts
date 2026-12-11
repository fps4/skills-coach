/**
 * The role → capability map (ADR-0002).
 *
 * identity-service says *who* you are and what roles you hold in this application. What a role may
 * do is decided here, in the product, and nowhere else. Roles arrive as opaque strings; an
 * unrecognised one grants nothing and is logged rather than guessed at.
 *
 * Adding a role to a person is operator configuration in identity-service. Adding a *capability* to
 * a role is a code change here — deliberately, because it changes what the product permits.
 */

export const CAPABILITIES = [
  'lesson:read',
  'drill:practice',
  // Adding words to your *own* deck. Separate from `drill:practice` because it writes content, and
  // a capability that permits writing should never be implied by one that permits reading (ADR-0012).
  'drill:curate',
  // Marking a reading article read. Separate from `lesson:read` for the same reason `drill:curate`
  // is separate from `drill:practice`: it writes learner state, and a capability that permits
  // writing should never be implied by one that permits reading (ADR-0017).
  'reading:track',
  'submission:write',
  'progress:read',
  // Writing a whole archive back. Not implied by anything: it writes across every collection a
  // learner owns at once, which is more authority than any single surface holds, and the same rule
  // that keeps `drill:curate` out of `drill:practice` keeps this out of `progress:read` (ADR-0020).
  'progress:restore',
  'pack:publish',
  'submission:read-all',
  'correction:write',
  'review:write',
  // Proposing a card for a word a learner asked to have filled in (ADR-0023). A coach's, and separate
  // from `pack:publish`: it writes a suggestion into one learner's queue, not content into a pack.
  'term:suggest',
  // Working the queues the worker serves: the word queue and the written-answer queue (ADR-0035
  // §1, §10). The `worker` holds it, and a coach does too, so a session can work a queue by hand
  // exactly as the worker does. `/mcp` keys on the coach's own capabilities, not on this one, so it
  // stays shut to the worker.
  'queue:work',
  // Recording a spoken answer and hearing it back (ADR-0035 §4). The learner's, on their own recordings
  // only. Separate from `submission:write` because it stores a person's voice, which is more than text.
  'speech:record',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * Three sets: a learner works through material, a coach authors it and corrects it, and the worker
 * works the queues. None can do another's job — a learner cannot read another learner's
 * submissions, a coach's machine credential cannot practise, and the worker can neither publish,
 * correct nor read a submission (ADR-0035 §10).
 */
export const ROLE_CAPABILITIES: Record<string, readonly Capability[]> = {
  learner: [
    'lesson:read',
    'drill:practice',
    'drill:curate',
    'reading:track',
    'submission:write',
    'progress:read',
    'progress:restore',
    'speech:record',
  ],
  coach: [
    'lesson:read',
    'pack:publish',
    'submission:read-all',
    'correction:write',
    'review:write',
    'term:suggest',
    'queue:work',
  ],
  // The queues' calls and nothing else: the words, and the written answers to an article's questions.
  // `lesson:read` is left out on purpose: the worker reads no pack and no block, only the queue it
  // is handed.
  worker: ['queue:work', 'term:suggest'],
};

/**
 * The role assumed when a token carries no `roles` claim. Per the integration guide, an absent
 * claim means "entitled to this app, granted nothing specific" — so we pick a documented baseline
 * rather than failing closed silently.
 */
export const DEFAULT_ROLE = 'learner';

export interface CapabilityResolution {
  capabilities: Set<Capability>;
  /** Roles on the token that this product does not recognise. Logged by the caller. */
  unknownRoles: string[];
  /** True when the baseline role was applied because the token carried none. */
  usedDefault: boolean;
}

export function resolveCapabilities(roles: string[] | undefined): CapabilityResolution {
  const usedDefault = !roles || roles.length === 0;
  const effective = usedDefault ? [DEFAULT_ROLE] : (roles as string[]);

  const capabilities = new Set<Capability>();
  const unknownRoles: string[] = [];

  for (const role of effective) {
    const granted = ROLE_CAPABILITIES[role];
    if (!granted) {
      unknownRoles.push(role);
      continue;
    }
    for (const capability of granted) capabilities.add(capability);
  }

  return { capabilities, unknownRoles, usedDefault };
}

export function hasCapability(capabilities: Set<Capability>, required: Capability): boolean {
  return capabilities.has(required);
}
