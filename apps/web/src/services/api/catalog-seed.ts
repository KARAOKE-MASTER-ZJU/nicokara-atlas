import seedUrl from "../../../data/sample-library.json?url";
import { parseCatalog } from "@/domain/catalog/snapshot.ts";

/** 本地隔离模式下使用的示例曲库（合成数据，不含真实收录） */
export async function loadCatalogSeed() {
  const response = await fetch(seedUrl);
  if (!response.ok) throw new Error("示例曲库未加载");
  return parseCatalog(await response.json());
}
