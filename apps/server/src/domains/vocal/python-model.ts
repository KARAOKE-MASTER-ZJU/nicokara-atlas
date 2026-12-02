import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { python, work } from "./config.js";
import { resolveRuntimePaths } from "../../runtime-paths.js";
import type { VocalResult, VocalModel } from "./model.js";

interface PendingInference {
  source: string;
  progress(seconds: number): void;
  resolve(result: VocalResult): void;
  reject(error: unknown): void;
}
type ModelEvent =
  | { type: "progress"; audio: string; seconds: number }
  | ({ type: "result"; audio: string } & VocalResult);

export class Model implements VocalModel {
  readonly child: ChildProcessWithoutNullStreams;
  failure: unknown;
  private pending: PendingInference | null;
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
    this.failure = null;
    this.pending = null;
    readline
      .createInterface({ input: this.child.stdout })
      .on("line", (line) => {
        if (!line.startsWith("PANNSEVENT ") || !this.pending) return;
        try {
          const event = JSON.parse(line.slice(11)) as ModelEvent;
          if (event.audio !== this.pending.source) return;
          if (event.type === "progress") this.pending.progress(event.seconds);
          if (event.type === "result") {
            const pending = this.pending;
            this.pending = null;
            pending.resolve(event);
          }
        } catch (error) {
          this.fail(error);
        }
      });
    let tail = "";
    this.child.stderr.on("data", (chunk) => {
      tail = (tail + chunk).slice(-2000);
    });
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.on("error", (error) => this.fail(error));
    this.child.on("exit", (code) =>
      this.fail(new Error(tail || "检测模型已退出（" + code + "）")),
    );
  }
  private fail(error: unknown) {
    this.failure = error;
    if (this.pending) {
      this.pending.reject(error);
      this.pending = null;
    }
  }
  infer(
    source: string,
    progress: (seconds: number) => void,
    signal: AbortSignal,
  ): Promise<VocalResult> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.pending = { source, progress, resolve, reject };
      signal.addEventListener(
        "abort",
        () => {
          this.fail(new Error("任务已取消"));
          this.close();
        },
        { once: true },
      );
      this.child.stdin.write(source + "\n");
    });
  }
  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}
