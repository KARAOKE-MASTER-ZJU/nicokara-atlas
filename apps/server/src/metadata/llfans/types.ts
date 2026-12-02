export type SourceId = number | string;
interface NamedCast {
  id: SourceId;
  fullName: string;
}
interface ArtistConfiguration {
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
export interface DownloadReport {
  startedAt: string;
  endpoint: string;
  seriesIds: string[];
  downloadComplete: boolean;
  pages: (PageInfo & { count: number })[];
  fetchedSongs: number;
  apiTotal?: number;
  fetchedVersions?: number;
  finishedAt?: string;
  error?: string;
}
export type CoverEvidence = Record<
  string,
  { versions?: Record<string, { source_url: string; status: string }> }
>;
