/**
 * 最近使用过的图标：本机偏好（`localStorage`），不进文档、不跨设备。
 * 和面板宽度一样属于"这台机器的习惯"，写失败不影响插入。
 */
import { reactive } from "vue";

const STORAGE_KEY = "sqraft.icons.recent.v1";
export const MAX_RECENT_ICONS = 24;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function load(): string[] {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((name): name is string => typeof name === "string").slice(0, MAX_RECENT_ICONS);
  } catch {
    return [];
  }
}

function save(names: readonly string[]): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(names));
  } catch {
    /* 写不进去只影响下次启动的"最近" */
  }
}

export const iconRecents = reactive<{ names: string[] }>({ names: load() });

/** 记一次使用：置顶、去重、截断。 */
export function rememberIcon(name: string): void {
  const next = [name, ...iconRecents.names.filter((item) => item !== name)].slice(0, MAX_RECENT_ICONS);
  iconRecents.names = next;
  save(next);
}
