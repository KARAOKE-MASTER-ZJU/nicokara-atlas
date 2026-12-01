export interface LibraryRecords {
  readonly tags: readonly {readonly id: string; readonly name: string; readonly scope: 'track' | 'songVersion' | 'video' | 'custom'}[]
  readonly tracks: readonly {readonly id: string; readonly title: string; readonly aliases: readonly string[]; readonly tagIds: readonly string[]}[]
  readonly versions: readonly {readonly id: string; readonly trackId: string; readonly displayName: string; readonly tagIds: readonly string[]}[]
  readonly videos: readonly {readonly id: string; readonly songVersionId: string; readonly title: string; readonly url: string; readonly tagIds: readonly string[]}[]
}

export interface AtlasBackup {
  readonly format: 'nicokara-atlas-backup'
  readonly schemaVersion: 1
  readonly exportedAt: string
  readonly library: LibraryRecords
  readonly favorites: readonly string[]
  readonly favoritesOwner?: string | null
  readonly preferences: {readonly pageSize: number}
}

export function validateLibrary<T extends LibraryRecords>(value: T): T
export function validateLibrary(value: unknown): LibraryRecords
export function parse(value: unknown): AtlasBackup
export function create(library: LibraryRecords, favorites: readonly string[], preferences: AtlasBackup['preferences'], favoritesOwner?: string | null): AtlasBackup
