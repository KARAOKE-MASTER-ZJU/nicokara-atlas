export interface FujiSong {
  songId: string;
  title: string;
  musicType: string;
  sourceUrl: string;
  sourceUrls: string[];
  kind: string;
  credits: { name: string; type: string; tax_id?: string | number | null }[];
}
export interface LlSong {
  song_id: string;
  title: string;
  series: { id: string | number; name: string | null }[];
  performer: { name: string };
}
export interface LibraryPolicyReport {
  removedTracks: string[];
  removedVersions: string[];
  mergedTracks: string[];
  mergedVersions: string[];
  itemRemaps: { from: string; to: string }[];
}
export interface OriginalCredit {
  sourceSongId?: string;
  sourceTitle: string;
  sourceCredit: string;
  sourceUrl: string;
}
export interface OriginalCreditSource {
  records: OriginalCredit[];
  failures?: unknown[];
  collectedAt?: string;
}
export interface CreditEntry extends OriginalCredit {
  trackId: string;
  versionId: string;
  title: string;
  artistNames: string[];
}
