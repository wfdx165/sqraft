/**
 * Token 健康检查（ADR-0042）：断链、别名环 / 超深、类型错配、深色缺失。
 *
 * 一处实现，MCP 的 `get_tokens.health` 与设计系统面板的警示点共用，
 * 避免两边对"什么算坏"给出不同答案。
 */
import { tokenPathsOfNode } from "./token-fields";
import { isTokenAlias, resolveTokenValue, type DocState } from "./model";
import { themeOf } from "./theme";

export type TokenHealthCode =
  | "TOKEN_ALIAS_CYCLE"
  | "TOKEN_MISSING"
  | "TOKEN_TYPE"
  | "TOKEN_DARK_MISSING";

export interface TokenHealth {
  path: string;
  code: TokenHealthCode;
  detail: string;
}

/** 文档里所有 Token 的健康问题；没有问题返回空数组。 */
export function tokenHealth(doc: DocState): TokenHealth[] {
  const out: TokenHealth[] = [];
  const seen = new Set<string>();
  const push = (path: string, code: TokenHealthCode, detail: string): void => {
    const key = `${path}|${code}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path, code, detail });
  };

  for (const [path, entry] of Object.entries(doc.tokens)) {
    for (const mode of ["light", "dark"] as const) {
      // 深色列缺省是合法状态（回退浅色），不用检查
      // 手改坏 / 半迁移的文件可能没有 values：按"没有值"处理，别让面板整块抛错
      if (mode === "dark" && entry.values?.dark === undefined) continue;
      const resolved = resolveTokenValue(doc, path, mode, entry.type);
      if (resolved.kind === "cycle") {
        push(path, "TOKEN_ALIAS_CYCLE", `${mode}: ${resolved.chain.join(" → ")}`);
      } else if (resolved.kind === "missing" && resolved.at !== path) {
        // `at === path` 说明是这条 Token 自己没有取值（手改坏 / 半迁移），
        // 不是引用问题；报出来只会得到 "a → a" 这种像成环的假线索
        push(path, "TOKEN_MISSING", `${mode}: ${[...resolved.chain, resolved.at].join(" → ")}`);
      } else if (resolved.kind === "type") {
        push(path, "TOKEN_TYPE", `${mode}: expected ${resolved.expected}, found ${resolved.found}`);
      }
    }
  }

  // 深色画板里引用、但自己没有深色列：提示级（不是错误，回退浅色是合法状态）
  const darkRefs = new Map<string, number>();
  for (const node of Object.values(doc.nodes)) {
    if (themeOf(doc, node.id) !== "dark") continue;
    for (const path of tokenPathsOfNode(node)) {
      darkRefs.set(path, (darkRefs.get(path) ?? 0) + 1);
    }
  }
  for (const [path, count] of darkRefs) {
    const entry = doc.tokens[path];
    if (!entry || entry.values?.dark !== undefined) continue;
    // 只有颜色 / 渐变才有深色列；数值 Token 压根不支持多模式，报"缺深色"是纯噪音
    if (entry.type === "number") continue;
    // 别名本来就是模式无关的：缺省深色列时回退的是"同一别名"，目标自己的深色列照样生效，
    // 不该当成"深色没定义"来报（MCP 实测里这会连着误报整条别名链）
    if (isTokenAlias(entry.values.light)) continue;
    push(path, "TOKEN_DARK_MISSING", `referenced by ${count} node(s) inside dark frames`);
  }

  return out;
}
