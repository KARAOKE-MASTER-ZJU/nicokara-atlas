interface TrackIdentity {readonly id: string; readonly title: string; readonly aliases?: readonly string[]}
interface VersionIdentity {readonly trackId: string; readonly displayName: string}
interface ResourcePart {page: number; part?: string; duration?: number | string}
interface SourceVideo {
  bvid: string
  title: string
  parts?: ResourcePart[]
  tags?: unknown
  tag?: unknown
  videoTags?: unknown
}
interface Attribution {
  part: ResourcePart
  trackId: string | null
  versionId: string | null
  candidateIds: string[]
  status: 'matched' | 'review' | 'unmatched'
  reason: string
}
interface TaggableVideo {
  id: string
  title: string
  url: string
  tagIds: string[]
  sourceTitle?: string
  sourcePartTitle?: string
}
export function videoSourceTags(item: SourceVideo): string[]
export function planSourceImport(tracks: readonly TrackIdentity[], item: SourceVideo, versions?: readonly VersionIdentity[]): Attribution[]
export function prepareAssignedResourceParts(trackId: string, item: SourceVideo, plan: Attribution[]): (ResourcePart & {versionId: string | null; sourceTags: string[]; url: string})[]
export function tagNewResources(added: TaggableVideo[], existing?: readonly TaggableVideo[], songNames?: string[]): void
interface Candidate<T> {readonly track: T; readonly score: number; readonly matchedName: string; readonly kind: string}
export function sourceCandidateQuery(item: {readonly title: string}, part: {readonly part?: string}): string
export function sourceImportCandidates<T extends TrackIdentity>(tracks: readonly T[], query: string, options?: {
  readonly automatic?: boolean
  readonly versions?: readonly VersionIdentity[]
}): Candidate<T>[]
