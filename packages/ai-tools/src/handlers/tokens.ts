// 工具名直接分派；每个分支保持原实现，ctx 提供 store 与宿主能力。
import {
  assertToken,
  blockedDeleteMessage,
  planTokenDelete,
  checkTokenAlias,
  isTokenAlias,
  tokenColorOf,
  tokenGradientOf,
  tokenHealth,
  tokenNumberOf,
  tokenPathOf,
  tokenValueOf,
  type GradientValue,
  type TokenEntry,
  type TokenValue,
} from "../shared";
import type { Handler } from "../types";

/**
 * 面向 agent 的 Token 摘要：文件里是两列 `values`，这里压成扁平的 `value` + `darkValue`
 * （ADR-0042 决策 12）。别名原样以 `{ alias }` 返回，让 agent 看得到链路起点。
 */
function tokenSummary(entry: TokenEntry): Record<string, unknown> {
  // 手改坏 / 半迁移的条目可能没有 values：走 tokenValueOf 的兜底，别让整张表读不出来
  const out: Record<string, unknown> = { type: entry.type, value: tokenValueOf(entry, "light") ?? null };
  if (entry.values?.dark !== undefined) out.darkValue = entry.values.dark;
  return out;
}

/** `get_tokens` */
export const handleGetTokens: Handler = async (ctx) => {
    // 仍以路径为键的扁平表：agent 会按 `tokens["color/x"]` 取值，改成数组等于把现存的调用全打断
    const tokens = Object.fromEntries(
      Object.entries(ctx.store.doc.tokens).map(([path, entry]) => [path, tokenSummary(entry)]),
    );
    // 健康问题：断链 / 别名环 / 类型错配 / 深色缺失（docs/specs/design-audit.md）
    const health = tokenHealth(ctx.store.doc);
    if (Object.keys(tokens).length === 0) {
      return JSON.stringify({
        tokens,
        health,
        hint: "当前文档没有设计系统。可以先用 define_token 建 Token，或直接用 fill / stroke 字面量。",
      });
    }
    return JSON.stringify({ tokens, health });
};

/** `define_token` */
export const handleDefineToken: Handler = async (ctx, args) => {
    const path = tokenPathOf(args.path);
    if (!path) {
      throw new Error(
        `Token 路径 "${String(args.path ?? "")}" 不合法：至少形如 color/primary，不能含空格或空段`,
      );
    }
    const type =
      args.type === "color" || args.type === "number" || args.type === "gradient" ? args.type : null;
    if (!type) throw new Error('type 只能是 "color"、"number" 或 "gradient"');
    const parse = (raw: unknown): string | number | GradientValue | null =>
      type === "color" ? tokenColorOf(raw) : type === "number" ? tokenNumberOf(raw) : tokenGradientOf(raw);
    const invalid = (raw: unknown): Error =>
      new Error(
        type === "color"
          ? `颜色 "${String(raw ?? "")}" 不合法：需要 #hex、rgb() 或 rgba()`
          : type === "number"
            ? `数值 "${String(raw ?? "")}" 不合法`
            : `渐变 ${JSON.stringify(raw ?? null)} 不合法：需要 { type: "linear" | "radial" | "angular" | "diamond", from, to, stops }，2–16 个色标`,
      );
    /** 别名值：`{ alias: "color/base" }`，同类型、不引向自己、不成环（ADR-0042）。 */
    const parseAlias = (raw: unknown, mode: "light" | "dark"): TokenValue | null => {
      if (!isTokenAlias(raw)) return null;
      const problem = checkTokenAlias(ctx.store.doc, path, raw.alias, type, mode);
      if (problem === "missing") throw new Error(`别名目标 "${raw.alias}" 不存在`);
      if (problem === "type") throw new Error(`别名目标 "${raw.alias}" 不是 ${type} Token，别名只能指向同类型 Token`);
      if (problem === "self") throw new Error(`Token "${path}" 不能指向自己`);
      if (problem === "cycle") {
        throw new Error(`TOKEN_ALIAS_CYCLE: alias ${path} → ${raw.alias} 会成环或超过 8 层`);
      }
      return { alias: raw.alias };
    };
    const value: TokenValue | null = isTokenAlias(args.value)
      ? parseAlias(args.value, "light")
      : parse(args.value);
    if (value === null) throw invalid(args.value);
    // `darkValue` 是可选的深色列；null 表示清掉已有的深色列，数值 Token 不支持多模式（ADR-0042）
    let darkValue: TokenValue | null | undefined;
    if (args.darkValue === undefined) darkValue = undefined;
    else if (args.darkValue === null) darkValue = null;
    else {
      darkValue = isTokenAlias(args.darkValue) ? parseAlias(args.darkValue, "dark") : parse(args.darkValue);
      if (darkValue === null) throw invalid(args.darkValue);
    }
    if (type === "number" && darkValue !== undefined && darkValue !== null) {
      throw new Error(
        `TOKEN_MODE_UNSUPPORTED: number tokens have a single value; ${path} cannot take darkValue.`,
      );
    }
    if (type === "gradient" && !isTokenAlias(value)) {
      const gradient = value as GradientValue;
      // 严格模式与节点上写字面量渐变同一套规则：色标必须是颜色 Token（ADR-0035 / ADR-0039）
      if (ctx.store.doc.strictTokens === true && gradient.stops.some((stop) => !stop.color.token)) {
        throw new Error("TOKEN_REQUIRED: gradient token stops must reference color tokens in strict mode.");
      }
      // 色标引用不存在的 Token：当场拒绝，别等到画布上出现洋红
      for (const stop of gradient.stops) assertToken(ctx.store, stop.color.token, `define_token(${path})`);
    }
    const prev = ctx.store.doc.tokens[path];
    if (prev && prev.type !== type) {
      throw new Error(`Token "${path}" 已存在且类型为 ${prev.type}，不能改成 ${type}`);
    }
    ctx.store.apply(
      {
        type: "token.define",
        params: {
          path,
          tokenType: type,
          value,
          ...(darkValue !== undefined ? { darkValue } : {}),
        },
      },
      "ai:define_token",
    );
    return JSON.stringify({
      ok: true,
      path,
      type,
      value,
      ...(typeof darkValue === "string" || typeof darkValue === "number" || (darkValue && typeof darkValue === "object")
        ? { darkValue }
        : {}),
    });
};

/** `rename_token` */
export const handleRenameToken: Handler = async (ctx, args) => {
    const from = tokenPathOf(args.from);
    const to = tokenPathOf(args.to);
    if (!from) throw new Error(`Token 路径 "${String(args.from ?? "")}" 不合法：至少形如 color/primary`);
    if (!to) throw new Error(`Token 路径 "${String(args.to ?? "")}" 不合法：至少形如 color/primary`);
    if (from === to) throw new Error("from 与 to 不能相同");
    if (!ctx.store.doc.tokens[from]) throw new Error(`Token "${from}" 不存在`);
    if (ctx.store.doc.tokens[to]) throw new Error(`Token "${to}" 已存在，不能重命名`);
    ctx.store.apply({ type: "token.rename", params: { from, to } }, "ai:rename_token");
    return JSON.stringify({ ok: true, from, to });
};

/** `delete_token` */
export const handleDeleteToken: Handler = async (ctx, args) => {
    const path = tokenPathOf(args.path);
    if (!path) throw new Error(`Token 路径 "${String(args.path ?? "")}" 不合法：至少形如 color/primary`);

    // 宽容解析：部分客户端会把布尔写成字符串；"false" / 缺省仍按拒绝处理（安全侧不放松）
    const detach = args.detach === true || args.detach === "true";
    const plan = planTokenDelete(ctx.store.doc, path, detach);
    if (plan.status === "missing") throw new Error(`Token "${path}" 不存在`);
    if (plan.status === "blocked") throw new Error(blockedDeleteMessage(ctx.store.doc, path, plan.refs, plan.tokenRefs, plan.value));
    if (plan.status === "aliased") {
      throw new Error(
        `Token "${path}" 仍是 ${plan.aliasedBy.join("、")} 的别名目标，不能删除：先把那些别名改成别的 Token。`,
      );
    }

    try {
      for (const cmd of plan.commands) ctx.store.apply(cmd, "ai:delete_token");
    } catch (error) {
      // 引用里含锁定节点时，core 只会说「节点「X」已锁定」：补上是谁在做哪件事
      throw new Error(
        `删除 Token "${path}" 失败：${error instanceof Error ? error.message : String(error)}` +
          "（引用含锁定节点时需先解锁）",
      );
    }
    return JSON.stringify({ ok: true, path, detached: plan.refs.length });
};
