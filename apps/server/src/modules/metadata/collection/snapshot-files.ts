import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { key as metadataKey } from "@/modules/metadata/identity.js";

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return fallback;
    throw error;
  }
}

export async function atomicJson(file: string, value: unknown): Promise<void> {
  const temporary = file + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, file);
}

export interface ResponseSnapshot<T> {
  url: string;
  time: number;
  collectedAt: string;
  etag: string | null;
  data: T;
  cached?: boolean;
}

export async function readResponseSnapshot<T>(directory: string, url: string) {
  await mkdir(directory, { recursive: true });
  const file = join(directory, metadataKey(url) + ".json");
  const cached = await readJson<ResponseSnapshot<T> | null>(file, null);
  return { file, cached };
}
