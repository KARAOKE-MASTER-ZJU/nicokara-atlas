import type {
  BilibiliFailure,
  SearchAdmission,
  SearchPolicyOptions,
  SearchPolicySnapshot,
  SearchPolicyState,
  Wait,
} from "./model.js";

export const SEARCH_INTERVALS = [
  [1000, 2000],
  [2000, 3000],
  [3000, 5000],
  [5000, 8000],
  [8000, 12000],
];
export function rejectionTier(recent: readonly boolean[]) {
  const rate = recent.length
    ? recent.filter((x) => !x).length / recent.length
    : 0;
  return rate === 0
    ? 0
    : rate <= 0.05
      ? 1
      : rate <= 0.15
        ? 2
        : rate <= 0.25
          ? 3
          : 4;
}
export const abortableSleep: Wait = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
export class AdaptiveSearchPolicy implements SearchAdmission {
  declare private now: () => number;
  declare private random: () => number;
  declare private sleep: Wait;
  declare private save: (state: SearchPolicySnapshot) => Promise<void>;
  declare private state: SearchPolicyState;
  declare private tail: Promise<void>;
  declare private inFlight: Set<Promise<void>>;
  declare private lastStartedAt: number;
  declare private recordTail: Promise<void>;
  constructor({
    now = Date.now,
    random = Math.random,
    sleep = abortableSleep,
    state = {},
    save = async () => {},
  }: SearchPolicyOptions = {}) {
    this.now = now;
    this.random = random;
    this.sleep = sleep;
    this.save = save;
    this.state = {
      recent: [],
      tier: 0,
      successStreak: 0,
      rejectionStreak: 0,
      cooldownUntil: 0,
      lastFinishedAt: 0,
      ...state,
    };
    this.tail = Promise.resolve();
    this.inFlight = new Set();
    this.lastStartedAt = 0;
    this.recordTail = Promise.resolve();
  }
  snapshot(): SearchPolicySnapshot {
    const s = this.state;
    return {
      ...s,
      intervalSeconds: SEARCH_INTERVALS[s.tier].map((ms) => ms / 1000),
      rejected: s.recent.filter((x) => !x).length,
      samples: s.recent.length,
      rejectionRate: s.recent.length
        ? s.recent.filter((x) => !x).length / s.recent.length
        : 0,
    };
  }
  async resetFailures() {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise((resolve) => (release = resolve));
    await previous;
    try {
      await Promise.all(this.inFlight);
      Object.assign(this.state, {
        recent: [],
        tier: 0,
        successStreak: 0,
        rejectionStreak: 0,
      });
      await this.save(this.snapshot());
    } finally {
      release();
    }
  }
  async run<T>(operation: () => T | Promise<T>, signal?: AbortSignal) {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise((resolve) => (release = resolve));
    await previous;
    try {
      await Promise.all(this.inFlight);
      signal?.throwIfAborted();
      const s = this.state,
        [min, max] = SEARCH_INTERVALS[s.tier];
      const gap = min + Math.floor(this.random() * (max - min + 1));
      const until = Math.max(
        s.cooldownUntil,
        s.lastFinishedAt ? s.lastFinishedAt + gap : 0,
      );
      if (until > this.now()) await this.sleep(until - this.now(), signal);
      signal?.throwIfAborted();
      this.lastStartedAt = this.now();
      try {
        const result = await operation();
        await this.record(true);
        return result;
      } catch (error) {
        if (!signal?.aborted)
          await this.record(
            (error as BilibiliFailure).searchRejected ? false : null,
          );
        throw error;
      }
    } finally {
      release();
    }
  }
  // Scan requests may overlap, but share admission, spacing and cooldown with
  // ordinary searches. Any rejection tier restricts new admissions to one.
  async runConcurrent<T>(
    operation: () => T | Promise<T>,
    signal?: AbortSignal,
    { maxConcurrency = 2 } = {},
  ) {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise((resolve) => (release = resolve));
    await previous;
    let finished!: () => void, slot!: Promise<void>;
    try {
      while (true) {
        signal?.throwIfAborted();
        const s = this.state,
          limit = s.tier === 0 ? Math.min(2, Math.max(1, maxConcurrency)) : 1;
        if (this.inFlight.size >= limit) {
          await Promise.race(this.inFlight);
          continue;
        }
        const [min, max] = SEARCH_INTERVALS[s.tier],
          gap = min + Math.floor(this.random() * (max - min + 1));
        const until = Math.max(
          s.cooldownUntil,
          this.lastStartedAt ? this.lastStartedAt + gap : 0,
          s.lastFinishedAt && (!this.lastStartedAt || s.tier > 0)
            ? s.lastFinishedAt + gap
            : 0,
        );
        if (until > this.now()) {
          await this.sleep(until - this.now(), signal);
          continue;
        }
        signal?.throwIfAborted();
        this.lastStartedAt = this.now();
        slot = new Promise((resolve) => (finished = resolve));
        this.inFlight.add(slot);
        break;
      }
    } finally {
      release();
    }
    try {
      const result = await operation();
      await this.record(true);
      return result;
    } catch (error) {
      if (!signal?.aborted)
        await this.record(
          (error as BilibiliFailure).searchRejected ? false : null,
        );
      throw error;
    } finally {
      this.inFlight.delete(slot);
      finished();
    }
  }
  async record(success: boolean | null) {
    const previous = this.recordTail;
    let release!: () => void;
    this.recordTail = new Promise((resolve) => (release = resolve));
    await previous;
    try {
      const s = this.state;
      s.lastFinishedAt = this.now();
      if (success !== null) {
        s.recent = [...s.recent, success].slice(-20);
      }
      if (success === false) {
        s.successStreak = 0;
        s.rejectionStreak++;
        s.tier = Math.max(s.tier, rejectionTier(s.recent));
        if (s.rejectionStreak >= 3) {
          s.cooldownUntil = this.now() + 180000;
          s.tier = 4;
          s.rejectionStreak = 0;
        }
      } else if (success === true) {
        s.rejectionStreak = 0;
        s.successStreak++;
        if (s.cooldownUntil <= this.now()) s.cooldownUntil = 0;
        // Ten consecutive successes are fresh recovery evidence even if the older
        // half of the rolling window still contains rejections from a blocked route.
        // In-flight successes must never accelerate requests during active cooldown.
        if (
          s.successStreak >= 10 &&
          s.cooldownUntil <= this.now() &&
          s.tier > 0
        ) {
          s.tier--;
          s.successStreak = 0;
        }
      } else {
        s.successStreak = 0;
        s.rejectionStreak = 0;
      }
      await this.save(this.snapshot());
    } finally {
      release();
    }
  }
}
