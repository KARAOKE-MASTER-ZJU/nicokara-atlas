import type {RuntimeConfig} from './runtime-config.ts'
import {parseCatalog} from '../../domain/catalog/snapshot.ts'

export interface CatalogViewer {
  readonly name: string
  readonly favoriteIds: ReadonlySet<string>
  readonly resourcePreferences: ReadonlyMap<string, string>
}

export const guest: CatalogViewer = {name: '', favoriteIds: new Set(), resourcePreferences: new Map()}

async function get(config: RuntimeConfig, path: string): Promise<unknown> {
  const response = await fetch(config.apiBase + path, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(path === '/library' ? 60000 : 15000),
  })
  if (!response.ok) throw new Error('读取失败（' + response.status + '）')
  return response.json()
}

export async function loadRemoteCatalog(config: RuntimeConfig) {
  const value = await get(config, '/library')
  if (!value || typeof value !== 'object' || !('data' in value)) throw new Error('云端曲库未返回数据')
  return parseCatalog(value.data)
}

export async function loadCatalogViewer(config: RuntimeConfig): Promise<CatalogViewer> {
  const session = await get(config, '/users/session')
  if (!session || typeof session !== 'object' || !('username' in session) || typeof session.username !== 'string') return guest
  const [favorites, preferences] = await Promise.all([
    get(config, '/favorites').catch(() => null),
    get(config, '/resource-preferences').catch(() => null),
  ])
  return {
    name: session.username,
    favoriteIds: new Set(Array.isArray(favorites) ? favorites.filter(id => typeof id === 'string') : []),
    resourcePreferences: new Map(
      preferences && typeof preferences === 'object'
        ? Object.entries(preferences).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        : [],
    ),
  }
}
