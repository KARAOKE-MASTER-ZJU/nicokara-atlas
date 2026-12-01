interface TrackIdentity {readonly id: string; readonly title: string; readonly aliases?: readonly string[]}
interface VersionIdentity {readonly trackId: string; readonly displayName: string}
interface Candidate<T> {readonly track: T; readonly score: number; readonly matchedName: string; readonly kind: string}
export function sourceCandidateQuery(item: {readonly title: string}, part: {readonly part?: string}): string
export function sourceImportCandidates<T extends TrackIdentity>(tracks: readonly T[], query: string, options?: {
  readonly automatic?: boolean
  readonly versions?: readonly VersionIdentity[]
}): Candidate<T>[]
