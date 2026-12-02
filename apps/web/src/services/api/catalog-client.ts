import { validateLibrary } from "@atlas/shared/rules/backup-data";
import { applyDelta } from "@atlas/shared/rules/library-changes";
import type { LibraryChange } from "@atlas/shared/rules/library-changes";
import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import { apiRequest, isRecord } from "./http.ts";

export interface CloudCatalog {
  readonly document: CatalogSnapshot;
  readonly version: string;
}

export interface LibraryTransport {
  read(since?: CloudCatalog): Promise<CloudCatalog | null>;
  readVersion(version: string): Promise<CloudCatalog | null>;
  patch(
    base: CloudCatalog,
    changes: readonly LibraryChange[],
  ): Promise<CloudCatalog>;
  replace(
    document: CatalogSnapshot,
    expectedVersion: string | null,
  ): Promise<CloudCatalog>;
}

function decode(value: unknown, base?: CloudCatalog): CloudCatalog {
  if (!isRecord(value) || typeof value.version !== "string" || !value.version) {
    throw new Error("云端曲库未返回有效版本");
  }
  if (value.unchanged === true) {
    if (base?.version === value.version) return base;
    throw new Error("曲库缓存版本不匹配");
  }
  if ("data" in value)
    return { version: value.version, document: validateLibrary(value.data) };
  if ("delta" in value && base && base.version === value.baseVersion) {
    return {
      version: value.version,
      document: validateLibrary(applyDelta(base.document, value.delta)),
    };
  }
  throw new Error("同步增量的基准版本不匹配");
}

const libraryPath = "/library";
const opts = { timeout: 60000, cache: "no-store" } as const;

async function readFull(path = libraryPath) {
  const result = await apiRequest(path, opts);
  return result === null ? null : decode(result);
}

export const libraryTransport: LibraryTransport = {
  async read(since) {
    if (!since) return readFull();
    const result = await apiRequest(
      libraryPath + "?" + new URLSearchParams({ since: since.version }),
      opts,
    );
    if (result === null) return null;
    try {
      return decode(result, since);
    } catch {
      return readFull();
    }
  },
  async readVersion(version) {
    const result = await readFull(
      libraryPath + "?" + new URLSearchParams({ version }),
    );
    if (result && result.version !== version)
      throw new Error("历史曲库基准版本不匹配");
    return result;
  },
  async patch(base, changes) {
    const result = await apiRequest(libraryPath, {
      ...opts,
      method: "PATCH",
      body: { changes, compact: true, baseVersion: base.version },
    });
    return decode(result, base);
  },
  async replace(document, expectedVersion) {
    const result = await apiRequest(libraryPath, {
      ...opts,
      method: "PUT",
      body: { data: document, expectedVersion },
    });
    return decode(result);
  },
};
