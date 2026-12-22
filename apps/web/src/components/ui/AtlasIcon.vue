<script setup lang="ts">
import {
  Activity,
  ArrowDownWideNarrow,
  Ban,
  ChevronLeft,
  ChevronRight,
  LogIn,
  User,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clock,
  CircleAlert,
  CircleCheck,
  Ellipsis,
  Copy,
  ExternalLink,
  Flag,
  Heart,
  Menu,
  ListFilter,
  Mic,
  Music,
  Pencil,
  Plus,
  RotateCw,
  Rss,
  Search,
  Server,
  Square,
  Star,
  Trash2,
  Unlink,
  Wifi,
  X,
} from "@lucide/vue";
import { computed } from "vue";

// 站内图标统一用 Lucide；这里只把站内的名字对到 Lucide 图标上
const icons = {
  chevron: ChevronDown,
  heart: Heart,
  close: X,
  copy: Copy,
  filter: ListFilter,
  star: Star,
  mic: Mic,
  edit: Pencil,
  search: Search,
  flag: Flag,
  external: ExternalLink,
  music: Music,
  check: Check,
  plus: Plus,
  unlinked: Unlink,
  refresh: RotateCw,
  rss: Rss,
  activity: Activity,
  server: Server,
  wifi: Wifi,
  clock: Clock,
  "arrow-up-right": ArrowUpRight,
  trash: Trash2,
  "check-circle": CircleCheck,
  alert: CircleAlert,
  sort: ArrowDownWideNarrow,
  menu: Menu,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "log-in": LogIn,
  user: User,
  more: Ellipsis,
  stop: Square,
  ban: Ban,
};

const props = defineProps<{ name: keyof typeof icons }>();
const size = computed(() =>
  props.name === "filter" ? 16 : props.name === "star" ? 18 : 17,
);
const stroke = computed(() =>
  props.name === "filter" ? 2 : props.name === "star" ? 1.7 : 1.8,
);
</script>

<template>
  <component
    :is="icons[name]"
    :size="size"
    :stroke-width="stroke"
    aria-hidden="true"
  />
</template>
