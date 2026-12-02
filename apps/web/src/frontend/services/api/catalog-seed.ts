import seedUrl from '../../../../../../src/imported-data.json?url'
import {parseCatalog} from '../../domain/catalog/snapshot.ts'

export async function loadCatalogSeed() {
  const response = await fetch(seedUrl)
  if (!response.ok) throw new Error('内置曲库未加载')
  return parseCatalog(await response.json(), 'seed')
}
