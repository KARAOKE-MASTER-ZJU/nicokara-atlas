import {validateLibrary} from '../../../../shared/rules/backup-data.mjs'
import {apiRequest, isRecord} from './http.ts'
import type {RuntimeConfig} from './runtime-config.ts'

export async function loadRemoteCatalog(config: RuntimeConfig) {
  if (config.mode !== 'ecs') throw new Error('本地模式不读取云端曲库')
  const value = await apiRequest('/library', {timeout: 60000})
  if (!isRecord(value) || !('data' in value)) throw new Error('云端曲库未返回数据')
  return {document: validateLibrary(value.data), version: typeof value.version === 'string' ? value.version : null}
}
