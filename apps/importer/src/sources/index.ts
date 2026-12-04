import type { Collector } from "../model.ts";
import { lovelive } from "./lovelive.ts";

/** 已接入的企划；BanG Dream!、偶像大师之后加在这里 */
export const collectors: readonly Collector[] = [lovelive];

export const findCollector = (source: string) =>
  collectors.find((collector) => collector.source === source);
