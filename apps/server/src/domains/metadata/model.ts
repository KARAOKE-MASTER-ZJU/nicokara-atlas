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
