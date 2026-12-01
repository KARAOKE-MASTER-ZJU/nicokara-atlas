import type {CatalogResult} from '../catalog/search.ts'
import type {Resource} from '../catalog/model.ts'
import type {CatalogPick} from '../catalog/selection.ts'
import {preferredResource, resourceUnavailable, sortedResources} from '../catalog/resources.ts'
import {normalizeKtvTitle} from '../../../../shared/rules/ktv-title.mjs'

export const ktvOrigin = 'https://ktv.starfreedomx.top'
export const roomIdPattern = /^[a-zA-Z0-9_-]{1,20}$/
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface KtvRoom {
  readonly roomId: string
  readonly uuid: string
  readonly username: string
  readonly connectionId: string
  readonly skipResourceCheck?: boolean
  readonly resourceCheckPrompted?: boolean
}

export interface KtvSongInput {
  readonly roomId: string
  readonly uuid: string
  readonly connectionId: string
  readonly requestId: string
  readonly skipResourceCheck: boolean
  readonly song: {readonly id: string; readonly title: string; readonly url: string; readonly addedBy: string}
}

export interface KtvCandidate {
  readonly video: Resource
  readonly trackTitle: string
}

export interface KtvChoice extends KtvCandidate {
  readonly picks: readonly CatalogPick[]
}

export function parseRoomId(raw: string) {
  let id = raw.trim()
  if (/^https?:\/\//i.test(id)) {
    let link: URL
    try { link = new URL(id) } catch { throw new Error('房间链接格式不正确') }
    if (link.origin !== ktvOrigin) throw new Error('请使用 ktv.starfreedomx.top 的房间链接')
    id = link.searchParams.get('roomId') || ''
  }
  if (!roomIdPattern.test(id)) throw new Error('请输入房间号或完整房间链接')
  return id
}

export function parseKtvName(raw: string) {
  const name = raw.trim()
  const invalid = [...name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  if (!name || name.length > 20 || invalid) throw new Error('请设置 1 到 20 个字符的点歌用户名')
  return name
}

function identity(video?: Resource) {
  if (!video || resourceUnavailable(video)) return ''
  try {
    const link = new URL(video.url)
    if (link.protocol !== 'https:' || !['www.bilibili.com', 'bilibili.com'].includes(link.hostname)) return ''
    if (!/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.test(link.pathname)) return ''
    return link.pathname.replace(/\/$/, '') + ':p' + (link.searchParams.get('p') || '1')
  } catch { return '' }
}

export const ktvEligible = (video?: Resource) => Boolean(identity(video))

export function buildKtvChoices(results: readonly CatalogResult[], picks: readonly CatalogPick[] | null,
  preferences: ReadonlyMap<string, string>, time: number, rejected: ReadonlySet<string> = new Set()): KtvChoice[] {
  const songs = new Map<string, KtvCandidate>(), videos = new Map<string, KtvCandidate>()
  for (const entry of results) {
    const resources = entry.versions.flatMap(version => version.resources).filter(ktvEligible)
    const chosen = preferredResource(sortedResources(resources.filter(video => !rejected.has(video.id)), time), preferences.get(entry.song.id))
    if (chosen) songs.set(entry.song.id, {video: chosen, trackTitle: entry.song.title})
    if (picks) for (const video of resources) videos.set(video.id, {video, trackTitle: entry.song.title})
  }
  const orderedPicks = picks ?? results.map(({song}) => ({kind: 'track' as const, id: song.id}))
  const choices = new Map<string, KtvCandidate & {picks: CatalogPick[]}>()
  for (const pick of orderedPicks) {
    const candidate = (pick.kind === 'track' ? songs : videos).get(pick.id)
    if (!candidate) continue
    const key = identity(candidate.video)
    const existing = choices.get(key)
    if (existing) existing.picks.push(pick)
    else choices.set(key, {...candidate, picks: [pick]})
  }
  return [...choices.values()]
}

export function ktvSongTitle(candidate: KtvCandidate) {
  return (normalizeKtvTitle(candidate.video.title) || candidate.trackTitle || 'B站视频').trim().slice(0, 100)
}

export function isResourceCheckFailure(code?: string) {
  return code === 'KTV_RESOURCE_UNVERIFIED' || code === 'KTV_RESOURCE_INVALID'
}
