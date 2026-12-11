import type { Collector } from "../model.ts";
import { bandori } from "./bandori.ts";
import { imas } from "./imas.ts";
import { lovelive } from "./lovelive.ts";

/** 已接入的企划 */
export const collectors: readonly Collector[] = [lovelive, bandori, imas];

export const findCollector = (source: string) =>
  collectors.find((collector) => collector.source === source);
