/**
 * The worker (ADR-0034, ADR-0035): polls the word-request queue and fills each word in, and polls
 * the written-answer queue and corrects each answer, and polls the drill-request queue and writes six
 * drills for each, and — when a transcription service is configured — polls the recordings queue, has each
 * recording transcribed, corrects the transcript and writes a short reply to it — spoken when a speech service is
 * configured too, otherwise posted as text alone — and posts that, all through `/coach/v1` as a coach would over MCP. Each task names its own
 * model; correction, drills and the reply start on the smallest current Claude model.
 *
 * A worker started without its secrets (the Anthropic key, the worker client secret) does not
 * crash-loop: it says once which are missing and waits to be stopped, so a deploy can bring it up
 * before they are put in place.
 */
import { loadTranscriber } from './adapters/index.js';
import { loadSpeaker } from './adapters/speakers.js';
import { CoachApi } from './coach-api.js';
import { taskModels, workerClient } from './config.js';
import { ClaudeAnswerCorrector } from './corrector.js';
import { ClaudeDrillModel, ModelDrillWriter } from './drill-writer.js';
import { ListeningAudioWorker, bytesPerCharacter, partCharacters, startNote } from './listening.js';
import { costOf, priceTable } from './prices.js';
import { ClaudeReplyWriter } from './reply-writer.js';
import { SpeechTurn, type Replier } from './speech-turn.js';
import { AnswerWorker, DrillWorker, RecordingWorker, WordWorker, type Logger } from './worker.js';
import { ClaudeCardWriter } from './writer.js';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name]?.trim() || fallback;
  if (value === undefined) throw new Error(`${name} is not set`);
  return value;
};

const log: Logger = {
  info: (msg, fields) => write(30, msg, fields),
  warn: (msg, fields) => write(40, msg, fields),
  error: (msg, fields) => write(50, msg, fields),
};

function write(level: number, msg: string, fields: Record<string, unknown> = {}): void {
  // pino's line shape, so the worker's logs read like the api's.
  process.stdout.write(`${JSON.stringify({ level, time: Date.now(), name: 'word-worker', msg, ...fields })}\n`);
}

const POLL_MS = Number(env('WORKER_POLL_SECONDS', '5')) * 1000;
const MODELS = taskModels(process.env);
const API_KEY = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
const CLIENT = workerClient(process.env);

let stopping = false;
let wake: (() => void) | undefined;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    stopping = true;
    wake?.();
  });
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

async function main(): Promise<void> {
  const missing = [...(API_KEY ? [] : ['ANTHROPIC_API_KEY']), ...(CLIENT.clientSecret ? [] : ['WORKER_CLIENT_SECRET'])];
  if (missing.length > 0) {
    log.warn('not configured; waiting idle — set these and recreate the container', { missing });
    while (!stopping) await sleep(60 * 60_000);
    return;
  }

  const api = new CoachApi({
    apiUrl: env('COACH_API_URL', 'http://api:8000'),
    tokenUrl: env('COACH_TOKEN_URL'),
    clientId: CLIENT.clientId,
    clientSecret: CLIENT.clientSecret as string,
  });
  log.info('signing in as', { clientId: CLIENT.clientId });
  if (CLIENT.usedLegacyName) {
    log.warn(
      'COACH_CLIENT_ID and COACH_CLIENT_SECRET are read for one more release; set WORKER_CLIENT_ID and WORKER_CLIENT_SECRET',
    );
  }
  // A model with no price would post its calls as free: refuse to start rather than skew the weekly limit.
  const prices = priceTable(process.env);
  costOf(prices, MODELS.corrections, 0, 0);
  costOf(prices, MODELS.drills, 0, 0);
  costOf(prices, MODELS.replies, 0, 0);

  const writer = new ClaudeCardWriter(API_KEY, MODELS.words);
  const corrector = new ClaudeAnswerCorrector(API_KEY, MODELS.corrections, prices);
  const drillWriter = new ModelDrillWriter(new ClaudeDrillModel(API_KEY, MODELS.drills), prices);
  const words = new WordWorker(api, log);
  const answers = new AnswerWorker(api, log);
  const drills = new DrillWorker(api, log);
  // Transcription is the port the recordings queue is worked through (ADR-0035 §5). With no service
  // named, or one that cannot be used, that queue idles, said once here; the other queues are not held up.
  const transcription = loadTranscriber(process.env);
  const recordings = new RecordingWorker(api, log);
  // Speech is the port the reply is spoken through (ADR-0035 §5). With no service named, replies are posted as text
  // alone (US-0020 AC-2), said once here. One that is named and cannot be used idles the reply step instead, said once
  // here: a typo must not turn every learner's reply into a voiceless one that cannot be made again.
  const speaking = loadSpeaker(process.env);
  const replier: Replier | undefined =
    speaking.kind === 'misconfigured'
      ? undefined
      : {
          writer: new ClaudeReplyWriter(API_KEY, MODELS.replies, prices),
          ...(speaking.kind === 'ready' ? { speaker: speaking.speaker } : {}),
        };
  const speech =
    transcription.kind === 'ready' ? new SpeechTurn(api, transcription.transcriber, corrector, replier) : undefined;
  if (transcription.kind === 'ready') {
    log.info('recordings: transcribing with', {
      service: transcription.transcriber.service,
      model: transcription.transcriber.model,
    });
  } else if (transcription.kind === 'none') {
    log.info('recordings queue idles: WORKER_TRANSCRIBE is not set');
  } else {
    log.warn('recordings queue idles: WORKER_TRANSCRIBE cannot be used', { problem: transcription.problem });
  }
  if (speaking.kind !== 'misconfigured' && !speech) {
    log.warn('replies idle: the recordings queue idles, so nothing is replied to');
  } else if (speaking.kind === 'ready') {
    log.info('recordings: replying with', {
      speech: `${speaking.speaker.service}/${speaking.speaker.model}`,
      model: MODELS.replies,
    });
  } else if (speaking.kind === 'none') {
    log.info('recordings: replies will be text only: speech is not configured, WORKER_SPEECH is not set', {
      model: MODELS.replies,
    });
  } else {
    log.warn('replies idle: WORKER_SPEECH cannot be used', { problem: speaking.problem });
  }

  // The audio of a listening text goes through the same speech port; with no service the queue is not read, said once.
  const listeningPart = partCharacters(process.env);
  if (listeningPart.problem) log.warn(listeningPart.problem);
  const listeningBytes = bytesPerCharacter(process.env);
  if (listeningBytes.problem) log.warn(listeningBytes.problem);
  const listening = new ListeningAudioWorker(api, log, Date.now, listeningPart.value, listeningBytes.value);
  const note = startNote(speaking);
  log[note.level](note.msg, note.fields);

  log.info('worker started', {
    models: MODELS,
    pollSeconds: POLL_MS / 1000,
  });

  let backoff = POLL_MS;
  while (!stopping) {
    // One pass per queue; a queue that cannot be read does not hold up the other.
    const passes: { queue: string; run: () => Promise<unknown> }[] = [
      {
        queue: 'words',
        run: async () => {
          const result = await words.cycle(writer);
          if (result.suggested + result.failed > 0) log.info('cycle done', { queue: 'words', ...result });
        },
      },
      {
        queue: 'written answers',
        run: async () => {
          const result = await answers.cycle(corrector);
          if (result.corrected + result.failed > 0) log.info('cycle done', { queue: 'written answers', ...result });
        },
      },
      {
        queue: 'drill requests',
        run: async () => {
          const result = await drills.cycle(drillWriter);
          if (result.answered + result.failed > 0) log.info('cycle done', { queue: 'drill requests', ...result });
        },
      },
      // Only with a transcription service to work through; without one the queue is not even read.
      ...(speech
        ? [
            {
              queue: 'recordings',
              run: async () => {
                const result = await recordings.cycle(speech);
                if (result.corrected + result.replied + result.failed > 0) {
                  log.info('cycle done', { queue: 'recordings', ...result });
                }
              },
            },
          ]
        : []),
      // Only with a speech service to work through; without one the queue is not even read.
      ...(speaking.kind === 'ready'
        ? [
            {
              queue: 'listening audio',
              run: async () => {
                const result = await listening.cycle(speaking.speaker);
                if (result.posted + result.failed > 0) log.info('cycle done', { queue: 'listening audio', ...result });
              },
            },
          ]
        : []),
    ];
    let failed = false;
    for (const pass of passes) {
      try {
        await pass.run();
      } catch (error) {
        // The queue or the account is unreachable for every item alike: back off as a whole.
        failed = true;
        log.error('cycle failed', {
          queue: pass.queue,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    backoff = failed ? Math.min(backoff * 2, 5 * 60_000) : POLL_MS;
    if (failed) log.error('backing off', { retryInSeconds: Math.round(backoff / 1000) });
    await sleep(backoff);
  }
  log.info('worker stopped');
}

main().catch((error: unknown) => {
  log.error('word worker could not start', { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
