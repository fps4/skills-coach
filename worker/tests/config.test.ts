import { describe, expect, it } from 'vitest';
import { taskModels, workerClient } from '../src/config.js';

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

describe('the model each task uses', () => {
  it('starts correction on the smallest Claude model and leaves word filling on WORKER_MODEL’s own default', () => {
    expect(taskModels({})).toEqual({
      words: 'claude-opus-5-5',
      corrections: 'claude-haiku-5-5',
      drills: 'claude-haiku-5-5',
      replies: 'claude-haiku-5-5',
    });
    expect(taskModels({ WORKER_MODEL_CORRECT: '  ' }).corrections).toBe('claude-haiku-5-5');
  });

  it('keeps word filling on WORKER_MODEL when correction is left unset', () => {
    expect(taskModels({ WORKER_MODEL: 'claude-sonnet-5-5' })).toEqual({
      words: 'claude-sonnet-5-5',
      corrections: 'claude-haiku-5-5',
      drills: 'claude-haiku-5-5',
      replies: 'claude-haiku-5-5',
    });
  });

  it('lets WORKER_MODEL_CORRECT change correction alone', () => {
    expect(taskModels({ WORKER_MODEL_CORRECT: 'claude-sonnet-5-5' })).toEqual({
      words: 'claude-opus-5-5',
      corrections: 'claude-sonnet-5-5',
      drills: 'claude-haiku-5-5',
      replies: 'claude-haiku-5-5',
    });
  });

  it('starts drill writing on the smallest Claude model when WORKER_MODEL_DRILLS is unset or blank', () => {
    expect(taskModels({}).drills).toBe('claude-haiku-5-5');
    expect(taskModels({ WORKER_MODEL_DRILLS: '  ' }).drills).toBe('claude-haiku-5-5');
  });

  it('starts the spoken reply on the smallest Claude model when WORKER_MODEL_REPLY is unset or blank', () => {
    expect(taskModels({}).replies).toBe('claude-haiku-5-5');
    expect(taskModels({ WORKER_MODEL_REPLY: '  ' }).replies).toBe('claude-haiku-5-5');
  });

  it('lets WORKER_MODEL_REPLY change the reply alone', () => {
    expect(taskModels({ WORKER_MODEL_REPLY: 'claude-sonnet-5-5' })).toEqual({
      words: 'claude-opus-5-5',
      corrections: 'claude-haiku-5-5',
      drills: 'claude-haiku-5-5',
      replies: 'claude-sonnet-5-5',
    });
  });

  it('lets WORKER_MODEL_DRILLS change drill writing alone', () => {
    expect(taskModels({ WORKER_MODEL_DRILLS: 'claude-sonnet-5-5' })).toEqual({
      words: 'claude-opus-5-5',
      corrections: 'claude-haiku-5-5',
      drills: 'claude-sonnet-5-5',
      replies: 'claude-haiku-5-5',
    });
  });
});
