import { isRecord } from "../../services/api/http.ts";

export const taskSections = [
  { id: "resources", label: "资源操作" },
  { id: "add", label: "添加歌曲" },
  { id: "import", label: "链接导入与待核对" },
  { id: "schedules", label: "定时任务与订阅" },
] as const;

export type TaskSection = (typeof taskSections)[number]["id"];
export interface TaskLocation {
  owner: string;
  section: TaskSection;
}

export function readTaskLocation(owner?: string): TaskLocation | undefined {
  const value: unknown = history.state?.atlasTask;
  if (!owner || !isRecord(value) || value.owner !== owner) return;
  const section = taskSections.find((item) => item.id === value.section);
  if (section) return { owner, section: section.id };
}

export function writeTaskLocation(location: TaskLocation | null, push = false) {
  const state = { ...history.state, atlasTask: location };
  if (push) history.pushState(state, "");
  else history.replaceState(state, "");
}
