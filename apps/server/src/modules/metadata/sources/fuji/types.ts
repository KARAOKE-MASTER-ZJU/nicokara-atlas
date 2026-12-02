export type FujiId = string | number;
export type FujiEndpoint = "list" | "music" | "tax";

export interface DirectoryRow {
  song_id: FujiId;
  music_type: string;
  name: string;
  link: string;
}

export interface Credit {
  type: string;
  name: string;
  tax_id: FujiId;
  link: string;
  cv?: string | null;
  solo?: boolean;
  production?: string;
  member?: Credit[];
}

export interface RecordingRow {
  song_id: FujiId;
  name: string;
  flag?: string | string[];
  unit?: Credit[];
  member?: Credit[];
  member_text?: string;
  song_text?: string;
}

export interface Taxonomy extends Credit {
  song?: RecordingRow[];
  music?: RecordingRow[];
  setlist?: boolean;
  date?: string | null;
}

export interface MusicDetail extends DirectoryRow {
  type: string;
  member?: Credit[];
  disc?: Credit[];
  live?: Credit[];
  digital?: boolean;
}

export interface ResponseData {
  list: DirectoryRow[] | Credit[];
  music: MusicDetail;
  tax: Taxonomy;
}

export interface Cached<T> {
  url: string;
  time: number;
  collectedAt: string;
  status: number;
  headers: Record<string, string>;
  data: T;
}

export interface Evidence {
  kind: string;
  members: Credit[];
  url: string;
  unit?: Credit;
  localKey?: string;
}

export interface FujiSong {
  songId: string;
  title: string;
  musicType: string;
  sourceUrl: string;
  sourceUrls: string[];
  kind: string;
  credits: { name: string; type: string; tax_id?: string | number | null }[];
}
export interface SelectedSong extends FujiSong {
  credits: Credit[];
  members: Credit[];
  units: Credit[];
  series?: string;
  collectedAt?: string;
}

export interface Overrides {
  excludedSongIds: FujiId[];
  unitAssociations: Record<
    string,
    { unitId: FujiId; basis?: string; sourceUrl?: string }
  >;
}
