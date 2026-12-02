import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export const ENDPOINT = "https://ll-fans.jp/api/graphql";
// The exact documents and ordered variables participate in the filenames of existing GraphQL snapshots.
export const songQuery = `query SongListPage(
  $filter: SongFilterInput!
  $orderBy: [QuerySongsOrderByOrderByClause!]!
  $page: Int!
  $first: Int!
) {
  songs(filter: $filter, orderBy: $orderBy, first: $first, page: $page) {
    paginatorInfo { currentPage hasMorePages total }
    data { id name seriesIds releasedOn artistVariants { id } songVersions { id name subtitleString artistVariantId isOriginal discTracks { id disc { id discographyVersion { id name discography { id name releasedAt } } } } } }
  }
}`;
export const artistQuery = `query { artistVariants { id displayName artistConfigurationCastSet { id name note characterCasts { id title characterId cast { id fullName } } artistConfiguration { id name note characters { id fullName member { id } } supportingCasts { id fullName } artist { id name } } } } seriesList { id name } }`;

export type SourceId = number | string;
interface NamedCast {
  id: SourceId;
  fullName: string;
}
export interface ArtistConfiguration {
  id: SourceId;
  name: string;
  note?: string | null;
  artist: { id: SourceId; name: string };
  characters?: (NamedCast & { member?: { id: SourceId } | null })[];
  supportingCasts?: NamedCast[];
}
export interface ArtistVariant {
  id: SourceId;
  displayName: string;
  artistConfigurationCastSet: {
    id: SourceId;
    name?: string;
    note?: string | null;
    characterCasts?: {
      id: SourceId;
      characterId: SourceId;
      title: string;
      cast?: NamedCast | null;
    }[];
    artistConfiguration?: ArtistConfiguration;
  };
}
export interface ArtistDictionary {
  artistVariants: ArtistVariant[];
  seriesList: { id: SourceId; name: string }[];
}
export interface SongHeader {
  id: SourceId;
  name: string;
  releasedOn: string | null;
  seriesIds: SourceId[];
  artistVariants?: { id: SourceId }[];
}
export interface SourceSong extends SongHeader {
  songVersions: {
    id: SourceId;
    name: string | null;
    subtitleString: string | null;
    artistVariantId: SourceId | null;
    isOriginal: boolean;
    discTracks: {
      id: SourceId;
      disc: {
        id: SourceId;
        discographyVersion: {
          id: SourceId;
          name: string | null;
          discography: {
            id: SourceId;
            name: string;
            releasedAt: string | null;
          };
        };
      };
    }[];
  }[];
}
export interface PageInfo {
  currentPage: number;
  hasMorePages: boolean;
  total: number;
}
export interface SongsPage<Song = SourceSong> {
  songs: { paginatorInfo: PageInfo; data: Song[] };
}
export interface GraphQLResponse<T> {
  data: T;
  errors?: { message: string }[];
}

export const snapshotDirectory = process.env.LLFANS_OUT || "outputs/llfans";
const snapshotLifetimeMs = 24 * 60 * 60 * 1000;
const requestIntervalMs = 1000;
let previousRequestAt = 0;

async function cachedResponse<T>(
  file: string,
): Promise<GraphQLResponse<T> | undefined> {
  try {
    const snapshot: {
      status: number;
      response?: GraphQLResponse<T>;
      collectedAt: string;
    } = JSON.parse(await readFile(file, "utf8"));
    const age = Date.now() - Date.parse(snapshot.collectedAt);
    if (
      snapshot.status === 200 &&
      snapshot.response?.data &&
      !snapshot.response.errors &&
      age < snapshotLifetimeMs
    ) {
      return snapshot.response;
    }
  } catch {
    // A missing or incomplete disk snapshot can be collected again.
  }
}

function parseResponse<T>(body: string): GraphQLResponse<T> | undefined {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export async function request<T>(
  name: string,
  query: string,
  variables: Record<string, unknown> = {},
  refresh = false,
): Promise<GraphQLResponse<T>> {
  const directory = snapshotDirectory + "/raw/requests";
  await mkdir(directory, { recursive: true });
  const key = createHash("sha256")
    .update(JSON.stringify({ endpoint: ENDPOINT, query, variables }))
    .digest("hex")
    .slice(0, 20);
  const file = directory + "/" + name + "-" + key + ".json";
  if (!refresh) {
    const cached = await cachedResponse<T>(file);
    if (cached) return cached;
  }

  const delay = Math.max(
    0,
    requestIntervalMs - (Date.now() - previousRequestAt),
  );
  await new Promise((resolve) => setTimeout(resolve, delay));
  previousRequestAt = Date.now();
  const http = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(120000),
  });
  const body = await http.text();
  const response = parseResponse<T>(body);
  // Keep the original response for review even when the upstream sends a denial page.
  const snapshot = {
    endpoint: ENDPOINT,
    collectedAt: new Date().toISOString(),
    query,
    variables,
    status: http.status,
    response: response ?? body,
  };
  await writeFile(file, JSON.stringify(snapshot, null, 2));
  if (
    !http.ok ||
    !response ||
    /captcha|access denied|Just a moment/i.test(body)
  ) {
    throw Error(`Access stopped: HTTP ${http.status}; ${body.slice(0, 200)}`);
  }
  return response;
}

export async function main(args: readonly string[]) {
  if (args[0] !== "probe") return;
  const query = args[1];
  console.log(
    JSON.stringify(
      await request("field-probe", query, {}, args.includes("--refresh")),
      null,
      2,
    ),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
