import { describe, expect, it } from 'vitest';
import { workerClient } from '../src/config.js';

describe('the worker’s client', () => {
  it('signs in as skills-coach-worker when nothing names a client', () => {
    expect(workerClient({}).clientId).toBe('skills-coach-worker');
    expect(workerClient({ WORKER_CLIENT_ID: '  ' }).clientId).toBe('skills-coach-worker');
  });

  it('reads the WORKER_CLIENT_* names', () => {
    const client = workerClient({ WORKER_CLIENT_ID: 'worker-x', WORKER_CLIENT_SECRET: 's3' });
    expect(client).toEqual({ clientId: 'worker-x', clientSecret: 's3', usedLegacyName: false });
  });

  it('still reads the old COACH_CLIENT_* names for one release, and says it did', () => {
    const client = workerClient({ COACH_CLIENT_ID: 'old-client', COACH_CLIENT_SECRET: 'old-secret' });
    expect(client).toEqual({ clientId: 'old-client', clientSecret: 'old-secret', usedLegacyName: true });
  });

  it('prefers the new names over the old', () => {
    const client = workerClient({
      WORKER_CLIENT_ID: 'new',
      WORKER_CLIENT_SECRET: 'new-secret',
      COACH_CLIENT_ID: 'old',
      COACH_CLIENT_SECRET: 'old-secret',
    });
    expect(client).toEqual({ clientId: 'new', clientSecret: 'new-secret', usedLegacyName: false });
  });

  it('has no secret when neither name is set', () => {
    expect(workerClient({}).clientSecret).toBeUndefined();
  });
});
