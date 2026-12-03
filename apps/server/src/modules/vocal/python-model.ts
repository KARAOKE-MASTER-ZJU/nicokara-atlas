import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { python, work } from "./config.js";
import type { VocalModel, VocalResult } from "./model.js";

interface PendingInference {
  source: string;
  progress(seconds: number): void;
  resolve(result: VocalResult): void;
  reject(error: unknown): void;
  detach(): void;
}
type ModelEvent =
  | { type: "progress"; audio: string; seconds: number }
  | ({ type: "result"; audio: string } & VocalResult);
const eventPrefix = "PANNSEVENT ";

export class PythonVocalModel implements VocalModel {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending: PendingInference | null = null;
  failure: unknown = null;

  constructor(entrypoint = resolveRuntimePaths().vocalEntrypoint) {
    this.child = spawn(
      python,
      [
        entrypoint,
        "--stdin",
        "--events",
        "--stream",
        "--threads",
        "1",
        "--output",
        path.join(work, "worker-report.json"),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    createInterface({ input: this.child.stdout }).on("line", (line) =>
      this.readEvent(line),
    );
    let diagnostic = "";
    this.child.stderr.on("data", (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-2000);
    });
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.on("error", (error) => this.fail(error));
    this.child.on("exit", (code) =>
      this.fail(new Error(diagnostic || "检测模型已退出（" + code + "）")),
    );
  }

  /** 解析 Python 标记为 PANNSEVENT 的输出，按音频路径匹配当前请求，再分别转交进度和最终结果。 */
  private readEvent(line: string) {
    const pending = this.pending;
    if (!pending || !line.startsWith(eventPrefix)) return;
    try {
      const event = JSON.parse(line.slice(eventPrefix.length)) as ModelEvent;
      if (event.audio !== pending.source) return;
      if (event.type === "progress") pending.progress(event.seconds);
      if (event.type === "result") {
        pending.detach();
        this.pending = null;
        pending.resolve(event);
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown) {
    this.failure = error;
    this.pending?.detach();
    this.pending?.reject(error);
    this.pending = null;
  }

  /** 把本地音频路径写给常驻的 PANNs 子进程。进度通过回调上报，最终返回平均歌声分和覆盖率，取消时终止子进程。 */
  infer(
    source: string,
    progress: (seconds: number) => void,
    signal: AbortSignal,
  ): Promise<VocalResult> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.fail(new Error("任务已取消"));
        this.close();
      };
      this.pending = {
        source,
        progress,
        resolve,
        reject,
        detach: () => signal.removeEventListener("abort", abort),
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else this.child.stdin.write(source + "\n");
    });
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}
