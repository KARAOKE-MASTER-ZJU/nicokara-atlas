import type { IncomingMessage } from "node:http";
import type { Readable } from "node:stream";
import { PassThrough, Transform, pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

export const requestLimits: Readonly<{ wire: number; decoded: number }> = {
  wire: 8 * 1024 * 1024,
  decoded: 64 * 1024 * 1024,
};
const tooLarge = () =>
  Object.assign(Error("本次修改超过同步大小限制，请减少单次操作或拆分导入"), {
    status: 413,
    code: "REQUEST_TOO_LARGE",
  });

export function bodyError<T>(cause: T) {
  const fields = cause as
    { status?: number; code?: unknown } | null | undefined;
  // 换成统一说法的只有两种情况：请求体超过上限、网关只回了 413 没给代码。
  // 自己报的 413 带着自己的代码（比如单份存储超过 8 MB），要原样给前端看。
  if (fields?.code === "FST_ERR_CTP_BODY_TOO_LARGE") return tooLarge();
  if (fields?.status === 413 && !fields.code) return tooLarge();
  if (typeof fields?.code === "string" && fields.code.startsWith("Z_"))
    return Object.assign(Error("压缩请求损坏，请刷新后重试"), { status: 400 });
  return cause;
}

export function decodePayload(
  incoming: Readable,
  contentEncoding?: string | string[],
) {
  const encoding = String(contentEncoding || "identity")
    .trim()
    .toLowerCase();
  if (encoding !== "identity" && encoding !== "gzip")
    throw Object.assign(Error("不支持此请求压缩格式"), { status: 415 });

  let bytes = 0;
  const wire = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > requestLimits.wire) done(tooLarge());
      else done(null, chunk);
    },
  });
  const decoded = new PassThrough();
  Object.defineProperty(decoded, "receivedEncodedLength", { get: () => bytes });
  const failed = (error: Error) => wire.destroy(error);
  incoming.once("error", failed);
  // Own the transforms, not the socket. A failed decoder must still allow a
  // 400/413 to be sent and the remaining raw bytes to be drained.
  pipeline(
    [wire, ...(encoding === "gzip" ? [createGunzip()] : []), decoded],
    () => {
      incoming.off("error", failed);
      incoming.unpipe(wire);
      if (!incoming.destroyed && !incoming.readableEnded) incoming.resume();
    },
  );
  incoming.pipe(wire);
  return decoded as PassThrough & { readonly receivedEncodedLength: number };
}

export async function readRequestBody(incoming: IncomingMessage) {
  const decoded = decodePayload(incoming, incoming.headers["content-encoding"]);
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of decoded as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > requestLimits.decoded) throw tooLarge();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    throw bodyError(error);
  }
}
