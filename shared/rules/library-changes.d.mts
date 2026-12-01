import type {LibraryRecords} from './backup-data.mjs'

export function equal(a: unknown, b: unknown): boolean
export function diff(base: LibraryRecords, next: LibraryRecords): unknown[]
