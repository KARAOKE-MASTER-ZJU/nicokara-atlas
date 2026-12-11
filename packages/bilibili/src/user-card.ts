import type { UpstreamEnvelope, UserCard } from "./model.js";
import type { BilibiliGateway } from "./gateway.js";

interface CardResponse {
  card?: {
    mid: string | number;
    name: string;
    sign: string;
    level_info?: { current_level: number };
  };
}

/** 读取指定 UID 的公开签名。只有 B 站明确返回 -404 时才表示用户不存在。 */
export async function readUserCard(
  gateway: BilibiliGateway,
  mid: string,
  signal?: AbortSignal,
): Promise<UserCard | null> {
  const result = await gateway.get<UpstreamEnvelope<CardResponse>>(
    "https://api.bilibili.com/x/web-interface/card?" +
      new URLSearchParams({ mid }),
    { label: "B 站用户卡片", signal, allowedCodes: [-404] },
  );
  if (result.code === -404) return null;
  const card = result.data?.card;
  const level = card?.level_info?.current_level;
  if (
    !card ||
    String(card.mid) !== mid ||
    typeof card.name !== "string" ||
    !card.name.trim() ||
    typeof card.sign !== "string" ||
    typeof level !== "number" ||
    !Number.isInteger(level) ||
    level < 0
  )
    throw new Error("B 站用户卡片数据不完整");
  return { mid, name: card.name, sign: card.sign, level };
}
