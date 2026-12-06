/**
 * 图标搜索：英文名、Lucide 标签、中文别名三层匹配。
 *
 * 多个关键词按 AND 处理（"arrow left" 命中 arrow-left）；每个关键词取最高分，
 * 总分排序，同分按名字排，保证结果稳定。纯函数，便于测试与 MCP 复用。
 */
import { ALIASES_BY_ICON } from "./aliases";
import type { IconEntry } from "./catalog";

export interface IconSearchOptions {
  /** 最多返回多少个（默认 240，避免一次渲染几千个节点） */
  limit?: number;
}

function scoreTerm(entry: IconEntry, term: string): number {
  const name = entry.name;
  if (name === term) return 1000;
  if (name.startsWith(`${term}-`)) return 800;
  if (name.startsWith(term)) return 760;

  const aliases = ALIASES_BY_ICON.get(name);
  if (aliases) {
    for (const alias of aliases) {
      if (alias.term === term) return 700 - alias.rank * 12;
      if (alias.term.includes(term) || term.includes(alias.term)) return 450;
    }
  }

  const tokens = new Set(name.split("-"));
  if (tokens.has(term)) return 680;
  if (name.includes(term)) return 500;

  let best = 0;
  for (const tag of entry.tags) {
    if (tag === term) best = Math.max(best, 420);
    else if (tag.startsWith(term)) best = Math.max(best, 360);
    else if (tag.includes(term)) best = Math.max(best, 220);
  }
  return best;
}

/** 搜索图标；分类过滤在面板层做（搜索本身不依赖分类规则）。 */
export function searchIcons(
  icons: readonly IconEntry[],
  query: string,
  options: IconSearchOptions = {},
): IconEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const limit = options.limit ?? 240;
  if (terms.length === 0) return [];
  const scored: { entry: IconEntry; score: number }[] = [];
  for (const entry of icons) {
    let total = 0;
    let ok = true;
    for (const term of terms) {
      const score = scoreTerm(entry, term);
      if (score === 0) {
        ok = false;
        break;
      }
      total += score;
    }
    // "arrow left" 这类多词查询：名字恰好拼成 arrow-left 的排在同族前面
    if (ok && entry.name === terms.join("-")) total += 500;
    if (ok) scored.push({ entry, score: total });
  }
  scored.sort((a, b) => b.score - a.score || (a.entry.name < b.entry.name ? -1 : 1));
  return scored.slice(0, limit).map((item) => item.entry);
}
