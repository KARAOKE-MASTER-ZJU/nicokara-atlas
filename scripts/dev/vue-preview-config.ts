export const vuePreviewDist = 'outputs/vue-preview/dist'
export const publicRuntimeConfigPath = '/src/runtime-config.json'

export function runtimeConfig(mode: 'isolated' | 'ecs') {
  return {mode, apiBase: '/api'} as const
}
