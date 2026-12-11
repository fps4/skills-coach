/**
 * The learner's drills for today (`GET /api/v1/drills/today`, ADR-0036 §7).
 *
 * Scoped to the caller like every learner route: nothing here takes a learner id. Answering goes
 * through the existing `POST /api/v1/drills/:drillItemId/attempts`.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireCapability } from '../auth/plugin.js';
import * as learners from '../services/learners.js';
import * as todays from '../services/todays-drills.js';
import type { ServiceContext } from '../services/context.js';

export function registerTodaysDrillRoutes(app: FastifyInstance, ctx: ServiceContext): void {
  app.get('/api/v1/drills/today', async (request) => {
    const auth = requireCapability(request, 'drill:practice');
    const learner = await learners.resolveLearner(ctx, auth.principal);
    const { packId } = z.object({ packId: z.string().optional() }).parse(request.query);
    return todays.todaysDrills(ctx, learner.learnerId, ctx.now(), packId);
  });
}
