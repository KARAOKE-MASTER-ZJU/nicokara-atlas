interface Candidate {id: string; title: string; aliases: readonly string[]}
interface ReviewData<T extends Candidate> {
  tracks: readonly T[]
}

export const reviewTag: string
export function sourceTrack<T extends Candidate>(data: ReviewData<T>, id: string): T | undefined
export function append<T extends Candidate & {tagIds: readonly string[]}>(data: {tracks: T[]; tags: {id: string}[]}, track: T): T
export function candidates<T extends Candidate>(data: ReviewData<T>, track: T): T[]
export function resolve<T extends Candidate>(data: ReviewData<T>, id: string, targetId?: string | null): T
