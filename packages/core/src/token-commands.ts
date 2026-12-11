/**
 * Token 命令：define / delete / rename 的落地与逆命令。
 *
 * 从 `DocStore.applyOne` 抽出来：store 只负责命令调度，Token 的引用遍历
 * （fill / stroke / 阴影颜色）与逆操作集中在这里维护。
 */
import type { DocState, NodeId, TokenEntry } from "./model";
import { isGradientValue, isTokenAlias, tokenColumnsOf } from "./model";
import type { Command } from "./store";
import { AppError } from "./errors";
import {
  hasNodeNumericTokenRef,
  mapNumericTokenRefs,
  mapOverrideNumericRefs,
  mapOverridePaints,
  mapTokenPaints,
} from "./token-refs";

export type TokenCommand = Extract<Command, { type: "token.define" | "token.delete" | "token.rename" }>;

/**
 * `changed` 里的伪节点 id：数值 Token 改值。
 * 宿主（渲染层）据此对自动尺寸文本做一次全量测量；颜色 Token 改值不需要。
 */
export const NUMERIC_TOKEN_CHANGED = "__numeric_token__";

/** 应用一条 token 命令，返回撤销它所需的逆命令。 */
export function applyTokenCommand(state: DocState, cmd: TokenCommand, changed: Set<NodeId>): { cmd: Command } {
  switch (cmd.type) {
    case "token.define": {
      const { path, tokenType, value, darkValue } = cmd.params;
      // 数值 Token 只有一列（ADR-0042）：命令层也拦一道，别指望调用方都记得
      if (tokenType === "number" && darkValue !== undefined && darkValue !== null) {
        throw new AppError("core.token.darkUnsupported", { path });
      }
      const prevToken = state.tokens[path];
      // 用 `tokenColumnsOf`：手改坏的条目可能没有 `values`，直接读 `prevToken.values.dark` 会抛 TypeError
      const prevColumns = tokenColumnsOf(prevToken);
      // `darkValue` 省略 = 保留原来的深色列（只改浅色时不误伤）；传 null = 明确清掉
      const dark = darkValue === undefined ? prevColumns.dark : darkValue === null ? undefined : darkValue;
      state.tokens[path] = {
        type: tokenType,
        values: dark === undefined ? { light: value } : { light: value, dark },
      };
      changed.add("__doc__" as NodeId);
      // 数值 Token 改值不影响节点上的引用，但布局/文本尺寸要按新值重算：
      // 把引用它的节点标脏，布局 pass 与文本 reflow 才知道要看它们。
      if (tokenType === "number") {
        changed.add(NUMERIC_TOKEN_CHANGED as NodeId);
        for (const node of Object.values(state.nodes)) {
          if (hasNodeNumericTokenRef(node, path)) changed.add(node.id);
        }
      }
      if (prevToken) {
        // 原来那条连浅色值都没有（手改坏的条目）：撤销的正确目标是"回到没有这条 Token"
        if (prevColumns.light === undefined) return { cmd: { type: "token.delete", params: { path } } };
        return {
          cmd: {
            type: "token.define",
            params: {
              path,
              tokenType: prevToken.type,
              value: prevColumns.light,
              darkValue: prevColumns.dark ?? null,
            },
          },
        };
      }
      // 新建 token 的逆是删除：撤销"粘贴带过来的 Token"要能真的清掉
      return { cmd: { type: "token.delete", params: { path } } };
    }
    case "token.delete": {
      const { path } = cmd.params;
      const prev = state.tokens[path];
      if (!prev) return { cmd: { type: "token.delete", params: { path } } };
      const columns = tokenColumnsOf(prev);
      // 先构造逆命令再删：坏条目（没有 values 也没有 value）不允许"删掉一半再抛错"，
      // 那会留下一条既丢了 Token、又不进撤销栈的状态。
      if (columns.light === undefined) throw new AppError("core.token.invalidEntry", { path });
      delete state.tokens[path];
      changed.add("__doc__" as NodeId);
      return {
        cmd: {
          type: "token.define",
          params: {
            path,
            tokenType: prev.type,
            value: columns.light,
            darkValue: columns.dark ?? null,
          },
        },
      };
    }
    case "token.rename": {
      const { from, to } = cmd.params;
      // 非法改名直接抛错：静默 no-op 会留下一条"撤销了却什么也没变"的历史
      if (from === to) throw new AppError("core.token.samePath", { from });
      const entry = state.tokens[from];
      if (!entry) throw new AppError("core.token.missing", { path: from });
      if (state.tokens[to]) throw new AppError("core.token.exists", { path: to });

      delete state.tokens[from];
      state.tokens[to] = entry;

      // 渐变 Token 的色标也可能引用这个颜色 Token：条目内部一起改（两列都要改）
      for (const [key, other] of Object.entries(state.tokens)) {
        if (other.type !== "gradient") continue;
        const values: TokenEntry["values"] = { light: other.values.light };
        let touched = false;
        const rename = (value: TokenEntry["values"]["light"]): TokenEntry["values"]["light"] => {
          if (!isGradientValue(value)) return value;
          let hit = false;
          const stops = value.stops.map((stop) => {
            if (stop.color?.token !== from) return stop;
            hit = true;
            return { ...stop, color: { token: to } };
          });
          if (!hit) return value;
          touched = true;
          return { ...value, stops };
        };
        values.light = rename(other.values.light);
        if (other.values.dark !== undefined) values.dark = rename(other.values.dark);
        if (!touched) continue;
        state.tokens[key] = { type: "gradient", values };
      }

      // 别名目标随动：两列里指向旧路径的 `{ alias }` 一起改成新路径（与色标同一事务）
      for (const [key, other] of Object.entries(state.tokens)) {
        const rename = (value: TokenEntry["values"]["light"]): TokenEntry["values"]["light"] =>
          isTokenAlias(value) && value.alias === from ? { alias: to } : value;
        const light = rename(other.values.light);
        const dark = other.values.dark === undefined ? undefined : rename(other.values.dark);
        if (light === other.values.light && dark === other.values.dark) continue;
        const values: TokenEntry["values"] = { light };
        if (dark !== undefined) values.dark = dark;
        state.tokens[key] = { type: other.type, values };
      }

      // 引用随动：填充、描边与阴影颜色（效果里的 Paint）都要跟着改
      for (const node of Object.values(state.nodes)) {
        const next = mapTokenPaints(node.style, from, (paint) => ({ ...paint, token: to }));
        if (next) {
          node.style = next;
          changed.add(node.id);
        }
        // 数值 Token 的引用也要搬过去（style / layout 两处）
        const numeric = mapNumericTokenRefs(node.style, node.layout, from, to);
        if (numeric) {
          if (numeric.style) node.style = numeric.style;
          if (numeric.layout) node.layout = numeric.layout;
          changed.add(node.id);
        }
        // 实例覆盖是另一份持久化差异：漏了它，下一次组件同步会把旧路径写回克隆节点
        if (mapOverridePaints(node, from, (paint) => ({ ...paint, token: to }))) changed.add(node.id);
        if (mapOverrideNumericRefs(node, from, to)) changed.add(node.id);
      }
      changed.add("__doc__" as NodeId);
      return { cmd: { type: "token.rename", params: { from: to, to: from } } };
    }
  }
}
