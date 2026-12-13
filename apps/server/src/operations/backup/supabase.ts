import type { BackupStorage } from "./remote-storage.js";

/** 打开一个私有备份桶，并从桶配置读取单个对象的大小限制。 */
export async function openSupabaseBucket(
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch,
  { createIfMissing }: { createIfMissing: boolean },
): Promise<BackupStorage> {
  const bucket = env.BACKUP_BUCKET || "nicokara-ecs-backups";
  if (!/^[A-Za-z0-9_-]+$/.test(bucket))
    throw new Error("Invalid backup bucket");
  const base = env.SUPABASE_URL,
    key = env.SUPABASE_SERVICE_KEY;
  if (!base || !key)
    throw new Error("Supabase backup credentials are not configured");

  const credentials = {
    apikey: key,
    Authorization: "Bearer " + key,
    "User-Agent": "nicokara-ecs-backup/2.0",
  };
  async function request(route: string, options: RequestInit = {}) {
    const operation = `Storage ${options.method || "GET"} ${route}`;
    let response: Response;
    try {
      response = await fetcher(`${base}/storage/v1${route}`, {
        ...options,
        signal: AbortSignal.timeout(120000),
        headers: { ...credentials, ...options.headers },
        redirect: "error",
      });
    } catch (cause) {
      throw new Error(`${operation}: ${(cause as Error).message}`, { cause });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(
        new Error(`${operation}: Supabase storage HTTP ${response.status}`),
        { status: response.status },
      );
    }
    return response;
  }
  const jsonPost = (route: string, data: unknown) =>
    request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const bucketRoute = "/bucket/" + bucket;
  let info: Response;
  try {
    info = await request(bucketRoute);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (!createIfMissing || (status !== 400 && status !== 404)) throw error;
    await (
      await jsonPost("/bucket", {
        id: bucket,
        name: bucket,
        public: false,
        file_size_limit: 52428800,
      })
    ).body?.cancel();
    info = await request(bucketRoute);
  }
  const config = (await info.json()) as {
    public?: boolean;
    file_size_limit?: number | null;
  };
  if (config.public !== false) throw new Error("Backup bucket must be private");
  const maxObjectBytes = config.file_size_limit ?? 16 * 1024 * 1024;
  if (!Number.isSafeInteger(maxObjectBytes) || maxObjectBytes < 1024)
    throw new Error("Invalid backup bucket file size limit");
  return {
    maxObjectBytes,
    async put(object, body) {
      const response = await request(`/object/${bucket}/${object}`, {
        method: "POST",
        headers: {
          "Content-Type":
            typeof body === "string"
              ? "application/json"
              : "application/octet-stream",
          "x-upsert": "true",
        },
        body,
      });
      await response.body?.cancel();
    },
    async get(object) {
      const response = await request(
        `/object/authenticated/${bucket}/${object}`,
      );
      if (!response.body)
        throw new Error("Empty backup object response: " + object);
      return response.body;
    },
    async list(directory) {
      const objects: string[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await (
          await jsonPost("/object/list/" + bucket, {
            prefix: directory,
            limit: 100,
            offset,
            sortBy: { column: "name", order: "desc" },
          })
        ).json();
        if (
          !Array.isArray(page) ||
          page.some((row) => typeof row?.name !== "string")
        )
          throw new Error("Invalid backup listing");
        objects.push(...page.map((row) => directory + "/" + row.name));
        if (page.length < 100) return objects;
      }
    },
    async remove(objects) {
      for (let offset = 0; offset < objects.length; offset += 100) {
        const response = await request("/object/" + bucket, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prefixes: objects.slice(offset, offset + 100),
          }),
        });
        await response.body?.cancel();
      }
    },
  };
}
