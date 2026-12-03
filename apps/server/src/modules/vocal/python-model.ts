import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { python, work } from "./config.js";
import type { VocalModel, VocalResult } from "./model.js";

// 当前正在等待常驻 Python 子进程返回的推理请求上下文
interface PendingInference {
  source: string;
  progress(seconds: number): void;
  resolve(result: VocalResult): void;
  reject(error: unknown): void;
  detach(): void;
}

// Python 子进程通过标准输出逐行推送的事件结构
type ModelEvent =
  | { type: "progress"; audio: string; seconds: number }
  | ({ type: "result"; audio: string } & VocalResult);

// 标准输出中标识结构化 JSON 事件的固定行前缀
const eventPrefix = "PANNSEVENT ";

// 基于常驻 Python PANNs 子进程的人声检测模型封装，通过 stdin/stdout 流式收发任务与事件
export class PythonVocalModel implements VocalModel {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending: PendingInference | null = null;
  failure: unknown = null;

  constructor(entrypoint = resolveRuntimePaths().vocalEntrypoint) {
    // 以单线程流式常驻模式启动 PANNs 推理脚本，避免每条音频重复加载模型权重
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
    // 仅截留 stderr 末尾 2000 字符作为子进程异常退出时的诊断信息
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

  /**
   * 解析标准输出中的 `PANNSEVENT ` JSON 行，按音频路径匹配当前请求后分发进度或结果
   * @param line 子进程标准输出的一行文本
   */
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

  /**
   * 标记模型进入故障态并拒绝当前挂起的推理 Promise
   * @param error 触发故障的异常对象
   */
  private fail(error: unknown) {
    this.failure = error;
    this.pending?.detach();
    this.pending?.reject(error);
    this.pending = null;
  }

  /**
   * 将本地音频路径写入常驻 PANNs 子进程并等待推理结果；收到取消信号时直接终止子进程
   * @param source 本地音频文件绝对路径
   * @param progress 已推理秒数回调
   * @param signal 取消信号
   * @returns 推理得到的平均歌声分、覆盖率及解码时长
   */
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

  /**
   * 关闭子进程标准输入并向常驻 Python 进程发送终止信号
   */
  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}
