import { detectImportSource } from "@atlas/bilibili";
import type { SourceKind } from "@atlas/bilibili";

export type SubmissionTarget =
  | {
      readonly kind: "video";
      readonly id: string;
      readonly page: number | null;
    }
  | {
      readonly kind: Exclude<SourceKind, "video">;
      readonly input: string;
    };

const fail = (message: string) =>
  Object.assign(new Error(message), { status: 400 });

/**
 * 解析一行输入：BV / av 号、视频链接（可带 ?p=）、合集 / 收藏夹 / UP 主链接或 UID
 * @param line 用户粘贴的一行
 */
export function parseSubmission(line: string): SubmissionTarget {
  const text = line.trim();
  const bare = /^(BV[0-9A-Za-z]{10}|av\d+)$/i.exec(text)?.[1];
  if (bare) return { kind: "video", id: normalizeId(bare), page: null };
  let source;
  try {
    source = detectImportSource(text);
  } catch (error) {
    throw fail((error as Error).message);
  }
  if (source.kind !== "video")
    return { kind: source.kind, input: source.input };
  const link = new URL(text);
  const id = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(
    link.pathname,
  )?.[1];
  if (!id) throw fail("请输入完整的 Bilibili 视频链接");
  const p = link.searchParams.get("p");
  if (p !== null && !/^[1-9]\d{0,3}$/.test(p)) throw fail("分 P 编号不正确");
  return { kind: "video", id: normalizeId(id), page: p ? Number(p) : null };
}

const normalizeId = (id: string) =>
  /^av/i.test(id) ? "av" + id.slice(2) : "BV" + id.slice(2);
