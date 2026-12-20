import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { HistoryStore } from './history-store.js';
import type { StateStore } from './state-store.js';
import type { GameMode, ScreenState, StoredPlay, TrackerState } from './types.js';

export const COACH_SKILLS = ['aim', 'speed', 'accuracy', 'reading'] as const;
export type CoachSkill = (typeof COACH_SKILLS)[number];

export type CoachStatus = 'demo' | 'no-credentials' | 'no-model' | 'no-plays' | 'waiting' | 'ready';

export const COACH_POLL_WINDOW_MS = 15_000;
export const COACH_HARD_STOP_MS = 10_000;
export const COACH_MAX_NEW_TOKENS = 32;
export const COACH_THREADS = 1;
export const COACH_SHORTLIST_LIMIT = 5;

const COACH_WORKER_MARK = 'olt-coach-infer';
const COACH_CONTEXT_SIZE = 2048;

export interface CoachInferenceInput {
  brief: string;
  shortlistLength: number;
  signal: AbortSignal;
}

export type CoachInference = (input: CoachInferenceInput) => Promise<unknown>;

export interface CoachRunnerOptions {
  historyStore: HistoryStore;
  stateStore: StateStore;
  hasClientSecret?: () => boolean;
  modelsDir?: string;
  infer?: CoachInference;
  loadInference?: (modelPath: string) => Promise<CoachInference>;
  now?: () => number;
  hardStopMs?: number;
}

interface PendingScore {
  userId: number | string;
  mode: GameMode;
  scoreId: string;
}

interface Flight {
  token: number;
  epoch: number;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  pending: PendingScore;
  shortlist: StoredPlay[];
}

interface WorkerInferMessage {
  type: 'infer';
  jobId: number;
  brief: string;
  shortlistLength: number;
  modelPath: string;
}

interface WorkerCancelMessage {
  type: 'cancel';
  jobId: number;
}

type WorkerInbound = WorkerInferMessage | WorkerCancelMessage;

interface WorkerResultMessage {
  type: 'result';
  jobId: number;
  skill: unknown;
  index: unknown;
}

interface WorkerStatusMessage {
  type: 'invalid' | 'aborted' | 'no-model';
  jobId: number;
}

type WorkerOutbound = WorkerResultMessage | WorkerStatusMessage;

class CoachModelUnavailable extends Error {
  constructor() {
    super('no-model');
    this.name = 'CoachModelUnavailable';
  }
}

export function isCoachSkill(value: unknown): value is CoachSkill {
  return typeof value === 'string' && (COACH_SKILLS as readonly string[]).includes(value);
}

export function renderCoachSentence(skill: CoachSkill, title: string): string {
  return `Practice ${skill} on ${title}.`;
}

export function coachLlamaLaunchOptions(): { gpu: false; maxThreads: number } {
  return { gpu: false, maxThreads: COACH_THREADS };
}

export function coachContextOptions(): { threads: number; contextSize: number } {
  return { threads: COACH_THREADS, contextSize: COACH_CONTEXT_SIZE };
}

export function coachPromptOptions(
  signal: AbortSignal,
  grammar: unknown,
): {
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
  grammar: unknown;
  budgets: { thoughtTokens: number };
} {
  return {
    maxTokens: COACH_MAX_NEW_TOKENS,
    temperature: 0,
    signal,
    grammar,
    budgets: { thoughtTokens: 0 },
  };
}

function countText(value: number | null): string {
  return value === null ? 'absent' : String(value);
}

export function buildShortlist(plays: readonly StoredPlay[]): StoredPlay[] {
  return plays.slice(-COACH_SHORTLIST_LIMIT).reverse();
}

export function buildCoachBrief(play: StoredPlay, shortlist: readonly StoredPlay[]): string {
  const lines = [
    `accuracy: ${play.accuracy}`,
    `result: ${play.passed ? 'pass' : 'fail'}`,
    `combo: ${countText(play.combo)}`,
    `title: ${play.title}`,
    `difficulty: ${play.difficulty}`,
  ];
  if (play.hits) {
    lines.push(
      `hits: 300=${countText(play.hits.count300)} 100=${countText(play.hits.count100)} 50=${countText(play.hits.count50)} geki=${countText(play.hits.countGeki)} katu=${countText(play.hits.countKatu)}`,
    );
    lines.push(`misses: ${countText(play.hits.countMiss)}`);
  } else {
    lines.push('hits: absent');
    lines.push('misses: absent');
  }
  if (play.approachRate !== null) {
    lines.push(`approach rate: ${play.approachRate}`);
  }
  lines.push(play.aimDifficulty === null ? 'aim: absent' : `aim: ${play.aimDifficulty}`);
  lines.push(play.speedDifficulty === null ? 'speed: absent' : `speed: ${play.speedDifficulty}`);
  lines.push('maps:');
  for (let index = 0; index < shortlist.length; index += 1) {
    const map = shortlist[index];
    if (!map) continue;
    lines.push(`${index}: ${map.title}`);
  }
  lines.push('Reply with JSON skill and index only. Do not think.');
  return lines.join('\n');
}

export function parseCoachOutput(
  value: unknown,
  shortlistLength: number,
): { skill: CoachSkill; index: number } | null {
  if (!value || typeof value !== 'object') return null;
  const skill = (value as { skill?: unknown }).skill;
  const index = (value as { index?: unknown }).index;
  if (!isCoachSkill(skill)) return null;
  if (typeof index !== 'number' || !Number.isInteger(index)) return null;
  if (index < 0 || index >= shortlistLength) return null;
  return { skill, index };
}

function isAllowedScreen(screen: ScreenState): boolean {
  switch (screen) {
    case 'RESULTS':
    case 'BROWSING':
    case 'IDLE':
      return true;
    case 'PLAYING':
      return false;
    default: {
      const unreachable: never = screen;
      return unreachable;
    }
  }
}

function scoreKey(userId: number | string, mode: GameMode, scoreId: string): string {
  return `${userId}:${mode}:${scoreId}`;
}

function findWeightFile(modelsDir: string): string | null {
  try {
    const entries = fs.readdirSync(modelsDir, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.gguf'))
      .map((entry) => entry.name)
      .sort();
    const name = names[0];
    if (!name) return null;
    return path.join(modelsDir, name);
  } catch {
    return null;
  }
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener(
      'abort',
      () => {
        reject(abortError());
      },
      { once: true },
    );
  });
}

function skillSchema(shortlistLength: number): unknown {
  const maximum = Math.max(0, shortlistLength - 1);
  return {
    type: 'object',
    properties: {
      skill: { enum: [...COACH_SKILLS] },
      index: { type: 'integer', minimum: 0, maximum },
    },
    required: ['skill', 'index'],
  };
}

interface LlamaPromptSession {
  prompt: (text: string, options: Record<string, unknown>) => Promise<string>;
}

interface LlamaGrammar {
  parse: (text: string) => unknown;
}

interface LlamaContext {
  getSequence: () => unknown;
  dispose?: () => Promise<void> | void;
}

interface LlamaModel {
  createContext: (options: { threads: number; contextSize: number }) => Promise<LlamaContext>;
}

interface LlamaBinding {
  loadModel: (options: { modelPath: string; gpuLayers: number }) => Promise<LlamaModel>;
  createGrammarForJsonSchema: (schema: unknown) => Promise<LlamaGrammar>;
}

interface LlamaNamespace {
  getLlama: (options: { gpu: false; maxThreads: number }) => Promise<LlamaBinding>;
  LlamaChatSession: new (options: { contextSequence: unknown }) => LlamaPromptSession;
}

async function importLlamaNamespace(): Promise<LlamaNamespace> {
  // Dynamic import so a missing or broken binding takes the no-model path and does not crash startup.
  const specifier = 'node-llama-cpp';
  return (await import(specifier)) as LlamaNamespace;
}

async function loadLlamaInference(modelPath: string): Promise<CoachInference> {
  const llamaModule = await importLlamaNamespace();
  const llama = await llamaModule.getLlama(coachLlamaLaunchOptions());
  const model = await llama.loadModel({ modelPath, gpuLayers: 0 });
  return async (input) => {
    if (input.signal.aborted) throw abortError();
    const context = await model.createContext(coachContextOptions());
    try {
      const grammar = await llama.createGrammarForJsonSchema(skillSchema(input.shortlistLength));
      const session = new llamaModule.LlamaChatSession({ contextSequence: context.getSequence() });
      const response = await session.prompt(input.brief, coachPromptOptions(input.signal, grammar));
      if (input.signal.aborted) throw abortError();
      try {
        return grammar.parse(response);
      } catch {
        return null;
      }
    } finally {
      if (typeof context.dispose === 'function') {
        await context.dispose();
      }
    }
  };
}

function isWorkerInbound(value: unknown): value is WorkerInbound {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return type === 'infer' || type === 'cancel';
}

function serveCoachWorker(port: NonNullable<typeof parentPort>): void {
  let inference: Promise<CoachInference> | null = null;
  let current: AbortController | null = null;
  let chain: Promise<void> = Promise.resolve();

  const run = async (message: WorkerInferMessage): Promise<void> => {
    const controller = new AbortController();
    current = controller;
    const hardStop = setTimeout(() => {
      controller.abort();
    }, COACH_HARD_STOP_MS);
    try {
      if (!inference) {
        inference = loadLlamaInference(message.modelPath);
      }
      const infer = await inference;
      if (controller.signal.aborted) {
        port.postMessage({ type: 'aborted', jobId: message.jobId } satisfies WorkerOutbound);
        return;
      }
      const output = await infer({
        brief: message.brief,
        shortlistLength: message.shortlistLength,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        port.postMessage({ type: 'aborted', jobId: message.jobId } satisfies WorkerOutbound);
        return;
      }
      const parsed = parseCoachOutput(output, message.shortlistLength);
      if (!parsed) {
        port.postMessage({ type: 'invalid', jobId: message.jobId } satisfies WorkerOutbound);
        return;
      }
      port.postMessage({
        type: 'result',
        jobId: message.jobId,
        skill: parsed.skill,
        index: parsed.index,
      } satisfies WorkerOutbound);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        port.postMessage({ type: 'aborted', jobId: message.jobId } satisfies WorkerOutbound);
        return;
      }
      inference = null;
      port.postMessage({ type: 'no-model', jobId: message.jobId } satisfies WorkerOutbound);
    } finally {
      clearTimeout(hardStop);
      if (current === controller) current = null;
    }
  };

  port.on('message', (message: unknown) => {
    if (!isWorkerInbound(message)) return;
    switch (message.type) {
      case 'cancel':
        current?.abort();
        return;
      case 'infer':
        chain = chain.then(() => run(message)).catch(() => undefined);
        return;
      default: {
        const unreachable: never = message;
        return unreachable;
      }
    }
  });
}

export class CoachRunner {
  private readonly historyStore: HistoryStore;
  private readonly stateStore: StateStore;
  private readonly hasClientSecret: () => boolean;
  private readonly infer: CoachInference | undefined;
  private readonly loadInference: ((modelPath: string) => Promise<CoachInference>) | undefined;
  private readonly now: () => number;
  private readonly hardStopMs: number;
  private readonly weightPath: string | null;
  private readonly usingStub: boolean;

  private pending: PendingScore | null = null;
  private readonly settled = new Set<string>();
  private lastPollAt: number | null = null;
  private lastScreen: ScreenState | null = null;
  private visitOpen = false;
  private runStartedThisVisit = false;
  private flight: Flight | null = null;
  private tokenSeq = 0;
  private epoch = 0;
  private modelFailed = false;
  private cachedInference: CoachInference | null = null;
  private worker: Worker | null = null;
  private workerJob = 0;
  private queue: Promise<void> = Promise.resolve();
  private noteScheduled = false;
  private stopped = false;

  constructor(options: CoachRunnerOptions) {
    this.historyStore = options.historyStore;
    this.stateStore = options.stateStore;
    this.hasClientSecret = options.hasClientSecret ?? (() => false);
    this.infer = options.infer;
    this.loadInference = options.loadInference;
    this.now = options.now ?? (() => Date.now());
    this.hardStopMs = options.hardStopMs ?? COACH_HARD_STOP_MS;
    this.usingStub = typeof options.infer === 'function';
    const modelsDir = options.modelsDir ?? path.join(process.cwd(), 'data', 'models');
    this.weightPath = this.usingStub ? null : findWeightFile(modelsDir);
  }

  start(): () => void {
    const unsubscribe = this.stateStore.subscribe((state) => {
      this.onState(state);
    });
    try {
      this.onState(this.stateStore.getState());
    } catch {
      // A missing model or a bad state snapshot must not throw out of startup.
    }
    return () => {
      this.stopped = true;
      unsubscribe();
      this.abortFlight();
      void this.worker?.terminate();
      this.worker = null;
    };
  }

  markCoachPoll(at: number = this.now()): void {
    this.lastPollAt = at;
    this.enqueue(() => this.consider());
  }

  notePostStartScore(input: {
    userId: number | string;
    mode: GameMode;
    scoreId: number | string;
  }): void {
    const scoreId = String(input.scoreId);
    const key = scoreKey(input.userId, input.mode, scoreId);
    if (this.settled.has(key)) return;
    this.pending = { userId: input.userId, mode: input.mode, scoreId };
    if (this.noteScheduled) return;
    this.noteScheduled = true;
    queueMicrotask(() => {
      this.noteScheduled = false;
      this.enqueue(() => this.consider());
    });
  }

  getStatus(): CoachStatus {
    const state = this.stateStore.getState();
    if (state.mode === 'demo') return 'demo';
    if (!this.hasClientSecret()) return 'no-credentials';
    if (this.modelFailed || (!this.usingStub && this.weightPath === null)) return 'no-model';
    const userId = state.profile.userId;
    if (userId === null) return 'no-plays';
    const plays = this.historyStore.getStoredPlays(userId, state.gameMode);
    if (plays.length === 0) return 'no-plays';
    const pendingHere =
      this.pending !== null &&
      this.pending.mode === state.gameMode &&
      String(this.pending.userId) === String(userId);
    if (this.flight || pendingHere) return 'waiting';
    const sentence = this.historyStore.getLastSentence(userId, state.gameMode);
    if (sentence) return 'ready';
    return 'waiting';
  }

  async whenSettled(): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      const pendingWork = this.queue;
      await pendingWork;
      if (pendingWork === this.queue && this.flight === null && !this.noteScheduled) return;
    }
    throw new Error('coach runner did not settle');
  }

  private onState(state: TrackerState): void {
    try {
      if (this.stopped) return;
      const screen = state.screenState;
      if (screen === this.lastScreen) return;
      this.lastScreen = screen;
      if (!isAllowedScreen(screen)) {
        this.visitOpen = false;
        this.runStartedThisVisit = false;
        this.abortFlight();
        return;
      }
      if (!this.visitOpen) {
        this.visitOpen = true;
        this.runStartedThisVisit = false;
      }
      this.enqueue(() => this.consider());
    } catch {
      // State listeners must return without throwing.
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue
      .catch(() => undefined)
      .then(() => task())
      .catch(() => undefined);
  }

  private pollFresh(): boolean {
    if (this.lastPollAt === null) return false;
    return this.now() - this.lastPollAt <= COACH_POLL_WINDOW_MS;
  }

  private modelAvailable(): boolean {
    if (this.modelFailed) return false;
    if (this.usingStub) return true;
    return this.weightPath !== null;
  }

  private abortFlight(): void {
    if (!this.flight) return;
    this.epoch += 1;
    this.flight.controller.abort();
    clearTimeout(this.flight.timer);
  }

  private settleScore(pending: PendingScore): void {
    this.settled.add(scoreKey(pending.userId, pending.mode, pending.scoreId));
    if (
      this.pending &&
      this.pending.scoreId === pending.scoreId &&
      this.pending.mode === pending.mode &&
      String(this.pending.userId) === String(pending.userId)
    ) {
      this.pending = null;
    }
  }

  private samePending(pending: PendingScore): boolean {
    return (
      this.pending !== null &&
      this.pending.scoreId === pending.scoreId &&
      this.pending.mode === pending.mode &&
      String(this.pending.userId) === String(pending.userId)
    );
  }

  private async consider(): Promise<void> {
    if (this.stopped) return;
    const state = this.stateStore.getState();
    if (state.mode === 'demo') return;
    if (!this.hasClientSecret()) return;
    if (!this.modelAvailable()) return;
    if (!isAllowedScreen(state.screenState)) return;
    if (!this.visitOpen || this.runStartedThisVisit || this.flight) return;
    if (!this.pollFresh()) return;
    const pending = this.pending;
    if (!pending) return;
    if (pending.mode !== state.gameMode) return;
    if (state.profile.userId === null || String(state.profile.userId) !== String(pending.userId)) {
      return;
    }

    const plays = this.historyStore.getStoredPlays(pending.userId, pending.mode);
    const target = plays.find((play) => play.scoreId === pending.scoreId);
    if (!target) return;
    const shortlist = buildShortlist(plays);
    if (shortlist.length === 0) return;

    const inference = await this.obtainInference();
    if (!inference || this.stopped) return;
    if (!this.visitOpen || !isAllowedScreen(this.stateStore.getState().screenState)) return;
    if (this.runStartedThisVisit || this.flight) return;
    if (!this.pollFresh() || !this.samePending(pending)) return;

    const brief = buildCoachBrief(target, shortlist);
    this.runStartedThisVisit = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.hardStopMs);
    const token = ++this.tokenSeq;
    const epoch = this.epoch;
    this.flight = { token, epoch, controller, timer, pending, shortlist };

    try {
      const outcome = await Promise.race([
        inference({
          brief,
          shortlistLength: shortlist.length,
          signal: controller.signal,
        }).then(
          (value) => ({ type: 'value' as const, value }),
          (error: unknown) => ({ type: 'error' as const, error }),
        ),
        waitForAbort(controller.signal).then(
          () => ({ type: 'abort' as const }),
          () => ({ type: 'abort' as const }),
        ),
      ]);

      const screenNow = this.stateStore.getState().screenState;
      if (
        epoch !== this.epoch ||
        controller.signal.aborted ||
        outcome.type === 'abort' ||
        !isAllowedScreen(screenNow)
      ) {
        return;
      }

      if (outcome.type === 'error') {
        if (outcome.error instanceof CoachModelUnavailable || isAbortError(outcome.error)) {
          if (outcome.error instanceof CoachModelUnavailable) this.modelFailed = true;
          return;
        }
        this.settleScore(pending);
        return;
      }

      if (!this.samePending(pending)) {
        this.settled.add(scoreKey(pending.userId, pending.mode, pending.scoreId));
        return;
      }

      const parsed = parseCoachOutput(outcome.value, shortlist.length);
      if (!parsed) {
        this.settleScore(pending);
        return;
      }
      const chosen = shortlist[parsed.index];
      if (!chosen) {
        this.settleScore(pending);
        return;
      }

      const latest = this.stateStore.getState();
      if (
        latest.mode === 'demo' ||
        !this.hasClientSecret() ||
        !isAllowedScreen(latest.screenState)
      ) {
        return;
      }
      if (!this.samePending(pending) || epoch !== this.epoch) return;

      this.historyStore.setLastSentence(
        pending.userId,
        pending.mode,
        renderCoachSentence(parsed.skill, chosen.title),
      );
      this.settleScore(pending);
    } catch (error) {
      if (error instanceof CoachModelUnavailable) {
        this.modelFailed = true;
        return;
      }
      if (controller.signal.aborted || isAbortError(error) || epoch !== this.epoch) return;
      this.settleScore(pending);
    } finally {
      clearTimeout(timer);
      if (this.flight?.token === token) this.flight = null;
    }
  }

  private async obtainInference(): Promise<CoachInference | null> {
    if (this.infer) return this.infer;
    if (this.modelFailed || this.weightPath === null) return null;
    if (this.cachedInference) return this.cachedInference;
    try {
      const created = this.loadInference
        ? await this.loadInference(this.weightPath)
        : this.createWorkerInference(this.weightPath);
      this.cachedInference = created;
      return created;
    } catch {
      this.modelFailed = true;
      return null;
    }
  }

  private createWorkerInference(modelPath: string): CoachInference {
    const worker = this.ensureWorker();
    return (input) => this.inferOnWorker(worker, modelPath, input);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { mark: COACH_WORKER_MARK },
    });
    worker.on('error', () => {
      this.modelFailed = true;
    });
    this.worker = worker;
    return worker;
  }

  private inferOnWorker(
    worker: Worker,
    modelPath: string,
    input: CoachInferenceInput,
  ): Promise<unknown> {
    const jobId = ++this.workerJob;
    return new Promise((resolve, reject) => {
      const onMessage = (message: unknown): void => {
        if (!message || typeof message !== 'object') return;
        const outbound = message as WorkerOutbound;
        if (outbound.jobId !== jobId) return;
        worker.off('message', onMessage);
        switch (outbound.type) {
          case 'result':
            resolve({ skill: outbound.skill, index: outbound.index });
            return;
          case 'invalid':
            resolve(null);
            return;
          case 'aborted':
            reject(abortError());
            return;
          case 'no-model':
            reject(new CoachModelUnavailable());
            return;
          default: {
            const unreachable: never = outbound;
            reject(new Error(String(unreachable)));
          }
        }
      };
      const onAbort = (): void => {
        worker.postMessage({ type: 'cancel', jobId } satisfies WorkerCancelMessage);
      };
      worker.on('message', onMessage);
      if (input.signal.aborted) {
        worker.off('message', onMessage);
        reject(abortError());
        return;
      }
      input.signal.addEventListener('abort', onAbort, { once: true });
      worker.postMessage({
        type: 'infer',
        jobId,
        brief: input.brief,
        shortlistLength: input.shortlistLength,
        modelPath,
      } satisfies WorkerInferMessage);
    });
  }
}

function isCoachWorkerData(data: unknown): data is { mark: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { mark?: unknown }).mark === COACH_WORKER_MARK
  );
}

const coachWorkerPort = parentPort;
if (!isMainThread && coachWorkerPort && isCoachWorkerData(workerData)) {
  serveCoachWorker(coachWorkerPort);
}
