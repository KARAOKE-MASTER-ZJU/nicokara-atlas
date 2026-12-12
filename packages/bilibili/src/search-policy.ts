import type {
  BilibiliFailure,
  RequestContext,
  SearchPolicyOptions,
  SearchPolicyState,
  Wait,
} from "./model.js";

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

function pausedError(label: string, remainingMs: number) {
  const remaining =
    remainingMs < 60_000
      ? Math.ceil(remainingMs / 1000) + " 秒"
      : Math.ceil(remainingMs / 60_000) + " 分钟";
  return Object.assign(
    new Error(`${label}暂时受限：B 站刚拦截过这类请求，约 ${remaining}后再试`),
    {
      code: "BILIBILI_REQUEST_REJECTED",
      searchRejected: true,
      retryable: true,
      stage: label,
    },
  );
}

/** 同一接口的请求串行执行；收到上游拦截时，立即通知正在排队的调用方。 */
export class AdaptiveSearchPolicy {
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: Wait;
  private readonly save: NonNullable<SearchPolicyOptions["save"]>;
  private state?: SearchPolicyState;
  private running = false;
  private readonly waiting: {
    start: () => void;
    pause: (ms: number) => void;
  }[] = [];

  constructor({
    now = Date.now,
    random = Math.random,
    sleep = abortableSleep,
    state,
    save = async () => {},
  }: SearchPolicyOptions = {}) {
    this.now = now;
    this.random = random;
    this.sleep = sleep;
    this.save = save;
    this.state = state && { ...state };
  }

  snapshot(): SearchPolicyState {
    return this.state
      ? { ...this.state }
      : { rejections: 0, pausedUntil: 0, lastFinishedAt: 0 };
  }

  assertAvailable(label: string) {
    const remaining = (this.state?.pausedUntil ?? 0) - this.now();
    if (remaining > 0) throw pausedError(label, remaining);
  }

  private async record(outcome: "success" | "rejected" | "failed") {
    const state = this.snapshot();
    state.lastFinishedAt = this.now();
    if (outcome === "rejected") {
      state.rejections++;
      const delay = Math.min(10_000 * 2 ** (state.rejections - 1), 300_000);
      state.pausedUntil = state.lastFinishedAt + delay;
      for (const waiter of this.waiting.splice(0)) waiter.pause(delay);
    } else if (outcome === "success") {
      state.rejections = 0;
      state.pausedUntil = 0;
    }
    this.state = state;
    await this.save({ ...state });
  }

  async run<T>(
    operation: () => T | Promise<T>,
    signal?: AbortSignal,
    context?: RequestContext<T>,
  ) {
    signal?.throwIfAborted();
    const label = context?.label ?? "请求";
    this.assertAvailable(label);
    if (this.running) {
      await new Promise<void>((start, reject) =>
        this.waiting.push({
          start,
          pause: (ms) =>
            reject(signal?.aborted ? signal.reason : pausedError(label, ms)),
        }),
      );
    } else {
      this.running = true;
    }
    try {
      signal?.throwIfAborted();
      if (this.state) {
        const gap = 1000 + Math.floor(this.random() * 1001);
        const wait = this.state.lastFinishedAt + gap - this.now();
        if (wait > 0) await this.sleep(wait, signal);
      }
      signal?.throwIfAborted();
      let result: T;
      try {
        result = await operation();
      } catch (error) {
        signal?.throwIfAborted();
        await this.record(
          (error as BilibiliFailure | null)?.searchRejected
            ? "rejected"
            : "failed",
        );
        throw error;
      }
      await this.record(
        context?.isSuccess && !context.isSuccess(result) ? "failed" : "success",
      );
      return result;
    } finally {
      const next = this.waiting.shift();
      if (next) next.start();
      else this.running = false;
    }
  }
}
