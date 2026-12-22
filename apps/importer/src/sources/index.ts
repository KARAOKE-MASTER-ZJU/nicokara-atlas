import type { Collector } from "../model.ts";
import { bandori } from "./bandori.ts";
import { ikonoijoy } from "./ikonoijoy.ts";
import { ilife } from "./ilife.ts";
import { imas } from "./imas.ts";
import { lovelive } from "./lovelive.ts";
import { sakamichi } from "./sakamichi.ts";

/** 已接入的企划 */
export const collectors: readonly Collector[] = [
  lovelive,
  bandori,
  imas,
  ikonoijoy,
  sakamichi,
  ilife,
];

export const findCollector = (source: string) =>
  collectors.find((collector) => collector.source === source);
