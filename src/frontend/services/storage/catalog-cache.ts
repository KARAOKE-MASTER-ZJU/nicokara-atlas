import {parseCatalog} from '../../domain/catalog/snapshot.ts'
import {readPreference} from './preferences.ts'

const libraryKey = 'nicokara-library'
const dirtyKey = 'nicokara-library-dirty'

async function readIndexedCatalog(): Promise<{value: unknown; dirty: boolean} | null> {
  if (typeof indexedDB === 'undefined') return null
  return new Promise(resolve => {
    const request = indexedDB.open('nicokara-atlas-library')
    let unavailable = false
    let connection: IDBDatabase | undefined
    function finish(value: {value: unknown; dirty: boolean} | null) {
      connection?.close()
      resolve(value)
    }
    request.onupgradeneeded = () => {
      // Preview never creates or upgrades databases.
      request.transaction?.abort()
    }
    request.onerror = () => finish(null)
    request.onblocked = () => {
      unavailable = true
      finish(null)
    }
    request.onsuccess = () => {
      connection = request.result
      if (unavailable || !connection.objectStoreNames.contains('state')) return finish(null)
      const transaction = connection.transaction('state', 'readonly')
      const store = transaction.objectStore('state')
      const library = store.get(libraryKey)
      const dirty = store.get(dirtyKey)
      transaction.onabort = transaction.onerror = () => finish(null)
      transaction.oncomplete = () => finish({value: library.result, dirty: dirty.result === '1'})
    }
  })
}

export async function loadCachedCatalog() {
  const indexed = await readIndexedCatalog()
  const cached = indexed?.value != null
    ? indexed
    : {value: readPreference(libraryKey), dirty: readPreference(dirtyKey) === '1'}
  if (!cached.value) return null
  try {
    const value: unknown = typeof cached.value === 'string' ? JSON.parse(cached.value) : cached.value
    return {snapshot: parseCatalog(value), dirty: cached.dirty}
  } catch {
    return null
  }
}
