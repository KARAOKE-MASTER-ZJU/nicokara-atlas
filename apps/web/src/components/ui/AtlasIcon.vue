<script setup lang="ts">
defineProps<{
  name:
    | "chevron"
    | "heart"
    | "close"
    | "copy"
    | "filter"
    | "star"
    | "mic"
    | "edit"
    | "search"
    | "flag"
    | "external"
    | "music"
    | "check"
    | "plus"
    | "unlinked";
}>();
</script>

<template>
  <svg
    :width="name === 'filter' ? 16 : name === 'star' ? 18 : 17"
    :height="name === 'filter' ? 16 : name === 'star' ? 18 : 17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="name === 'filter' ? 2 : name === 'star' ? 1.7 : 1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-if="name === 'chevron'" d="m6 9 6 6 6-6" />
    <path
      v-else-if="name === 'heart'"
      d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1Z"
    />
    <path v-else-if="name === 'close'" d="m6 6 12 12M18 6 6 18" />
    <template v-else-if="name === 'copy'">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </template>
    <path v-else-if="name === 'filter'" d="M3 6h18M7 12h10M10 18h4" />
    <path
      v-else-if="name === 'star'"
      d="m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91Z"
    />
    <path
      v-else-if="name === 'edit'"
      d="m15 5 4 4M4 20l4.3-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"
    />
    <template v-else-if="name === 'mic'">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
    </template>
    <path v-else-if="name === 'flag'" d="M5 21V4h12l-2 4 2 4H5" />
    <path
      v-else-if="name === 'external'"
      d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"
    />
    <template v-else-if="name === 'music'">
      <path d="M9 18V5l11-2v13" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="16" r="2.5" />
    </template>
    <path v-else-if="name === 'check'" d="m5 12.5 4.5 4.5L19 7" />
    <path v-else-if="name === 'plus'" d="M12 5v14M5 12h14" />
    <template v-else-if="name === 'unlinked'">
      <circle cx="12" cy="12" r="8" />
      <path d="M8.5 12h7" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </template>
  </svg>
</template>
