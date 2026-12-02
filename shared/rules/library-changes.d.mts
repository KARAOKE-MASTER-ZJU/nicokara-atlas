import type {LibraryRecords} from './backup-data.mjs'

export type LibraryGroup = keyof LibraryRecords
export type FieldValue = {readonly value?: unknown}
export type ChangedField = {readonly field: string; readonly before: FieldValue; readonly after: FieldValue}
type RecordValue = {readonly id: string}
type ChangeKey = {readonly group: LibraryGroup; readonly id: string}

export type LibraryChange = ChangeKey & (
  | {readonly type: 'add'; readonly after: RecordValue}
  | {readonly type: 'remove'; readonly before: RecordValue}
  | {readonly type: 'update'; readonly fields: readonly ChangedField[]}
)

export interface LibraryConflict extends ChangeKey {
  readonly field: string | null
  readonly before: FieldValue
  readonly local: FieldValue
  readonly remote: FieldValue
}

export function equal(a: unknown, b: unknown): boolean
export function diff(base: LibraryRecords, next: LibraryRecords): LibraryChange[]
export function apply<T extends LibraryRecords>(current: T, changes: readonly LibraryChange[]): {data: T; conflicts: LibraryConflict[]}
export function applyDelta<T extends LibraryRecords>(base: T, delta: unknown): T

export type LibraryDelta = {
  [Group in LibraryGroup]: {
    upsert: LibraryRecords[Group][number][]
    remove: string[]
    order?: string[]
  }
}
export function validate(changes: unknown): asserts changes is readonly LibraryChange[]
export function delta(base: LibraryRecords, next: LibraryRecords): LibraryDelta
