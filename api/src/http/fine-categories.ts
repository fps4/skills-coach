/**
 * Where a learner's fine categories stand (`/api/v1/error-log/categories`, ADR-0036 §6).
 *
 * Scoped to the caller like every learner route: nothing here takes a learner id.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireCapability } from '../auth/plugin.js';
import * as learners from '../services/learners.js';
import * as fineCategories from '../services/fine-categories.js';
import type { ServiceContext } from '../services/context.js';

export function registerFineCategoryRoutes(app: FastifyInstance, ctx: ServiceContext): void {
  app.get('/api/v1/error-log/categories', async (request) => {
    const auth = requireCapability(request, 'progress:read');
    const learner = await learners.resolveLearner(ctx, auth.principal);
    const { packId } = z.object({ packId: z.string().optional() }).parse(request.query);
    return { categories: await fineCategories.listFineCategoryStates(ctx, learner.learnerId, packId) };
  });
}
