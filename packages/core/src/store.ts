/**
 * 命令系统：文档变更的唯一入口（ADR-0001）。
 * 确定性 + 可逆 + 可批量；GUI、AI、撤销重做全部走这里。
 */

import type { ComponentPropertyDef, DocNode, DocState, NodeId, PageGroup, PageGroupId, TokenEntry, TokenType } from "./model";
import { createNode, isRootNodeType, walkSubtree, worldRect } from "./model";
import {
  applyPageGroupCommand,
  expandPageGroupCommand,
  getPageGroup,
  isPageLockedByGroup,
  validatePageGroupCommand,
} from "./page-group";
import type { ComponentPropertyDef, DocNode, DocState, NodeId, ThemeMode, TokenType } from "./model";
import { createNode, isRootNodeType, walkSubtree, worldRect, type TokenValue } from "./model";
import { AppError } from "./errors";
import { applyTokenCommand } from "./token-commands";
import { clampSides } from "./polygon";
import {
  buildSlotDefaultRoots,
  componentOrder,
  computeOuterOverride,
  computeOverridePatch,
  computeSelfOverride,
  findInstanceNodeByKey,
  findOuterOverrideOwner,
  findOverrideOwner,
  materializeInstance,
  nodeKey,
  planInstanceSync,
  planOverrideReset,
  planSwapInstanceClone,
  wouldCreateComponentCycle,
  type SyncOp,
} from "./component";
import { normalizeVector, scaleVector, validateVector, vectorBounds, type VectorPath } from "./vector";
import { collectLayoutContainers, solveContainer } from "./layout-pass";
import { expandDuplicate, type DuplicateParams } from "./duplicate";
import { expandAlign, expandDistribute, expandReorder, type AlignParams, type DistributeParams, type ReorderParams } from "./arrange";
import { expandGroup, expandUngroup, type GroupParams } from "./group";
import {
  planVariantAdd,
  planVariantCombine,
  planVariantRemove,
  planVariantRemoveValue,
  planVariantSet,
  planVariantUpdateProperty,
} from "./variant";
import { expandScale, type ScaleParams } from "./scale";
import { expandRotate, type RotateParams } from "./rotate";
import { booleanOpOf, expandBoolean, expandConvertToPath, type BooleanCommandParams } from "./path-ops";
import { allowsLinksAt, assertNodeCreateLinks, assertNodeUpdateLinks, linkCleanupForPage, linkStripTargets, normalizeInteractions } from "./interaction";

export type Command =
  | { type: "node.create"; params: { nodes: DocNode[]; parentId: NodeId | null; index?: number } }
  /** 文档级开关：Token 严格模式（ADR-0035）。文档属性必须走命令，才能进撤销栈与保存。 */
  | { type: "doc.setStrictTokens"; params: { value: boolean } }
  /** 文档默认主题（ADR-0042）：颜色 Token 缺省解析用的模式 */
  | { type: "doc.setDefaultTheme"; params: { value: ThemeMode } }
  | { type: "node.delete"; params: { nodeId: NodeId } }
  | { type: "node.update"; params: { nodeId: NodeId; patch: Partial<DocNode> } }
  /** 复制子树：新 id 由 `planDuplicate` 在命令创建前分配，展开成 node.create */
  | { type: "node.duplicate"; params: DuplicateParams }
  /** 层级顺序：只改同一父级内的 children 顺序，展开成 node.reparent */
  | { type: "node.reorder"; params: ReorderParams }
  /** 对齐：单选对父内容区、多选对选区包围盒，展开成 node.update */
  | { type: "node.align"; params: AlignParams }
  /** 分布：至少 3 个节点等间距，两端不动 */
  | { type: "node.distribute"; params: DistributeParams }
  /** 分组：包一层轻量容器（不填充、不裁剪、尺寸跟随子节点并集） */
  | { type: "node.group"; params: GroupParams }
  /** 解组：子节点提升到组的父级，保持世界坐标 */
  | { type: "node.ungroup"; params: { nodeId: NodeId } }
  /** 等比缩放：几何/圆角/字号/描边/效果/裁切一起按比例 */
  | { type: "node.scale"; params: ScaleParams }
  /** 旋转：绕世界坐标中心转，单选中心=自身中心 */
  | { type: "node.rotate"; params: RotateParams }
  /** 布尔运算：结果烘焙成普通 path，展开成 node.create + node.delete（ADR-0040） */
  | { type: "boolean.union" | "boolean.subtract" | "boolean.intersect" | "boolean.exclude"; params: BooleanCommandParams }
  /** 形状原地转成路径；id / 样式 / 父级 / 层级不变 */
  | { type: "node.convertToPath"; params: { nodeIds: NodeId[] } }
  /** 把选区转为主组件：单容器原地转换/提升，多选自动包一层 */
  | { type: "component.create"; params: { nodeIds: NodeId[]; componentId?: NodeId; name?: string } }
  /**
   * 窄重父级：保持调用方给定的局部坐标；用于组件包裹、顶层提升与插槽填充。
   * `parentId: null` = 提到文档根节点（只允许主组件，见 ADR-0025）。
   */
  | { type: "node.reparent"; params: { nodeId: NodeId; parentId: NodeId | null; index?: number; x?: number; y?: number } }
  /** 插入实例并物化整棵子树；nodeId 由调用方在命令创建前生成 */
  | { type: "instance.create"; params: { componentId: NodeId; parentId: NodeId; nodeId: NodeId; x: number; y: number; name?: string } }
  /** 重置实例覆盖：不传 mainId 表示全部；fields 支持顶层字段与 style.<子字段> */
  | { type: "instance.resetOverride"; params: { instanceId: NodeId; mainId?: NodeId; fields?: string[] } }
  /** 把主组件里的画板/分组转成具名插槽；默认内容是原有子节点 */
  | { type: "slot.create"; params: { nodeId: NodeId; name?: string } }
  /** 用已有节点填充实例里的插槽（默认内容整体被替换）；dx/dy 为拖动产生的世界偏移 */
  | { type: "slot.fill"; params: { slotId: NodeId; nodeIds: NodeId[]; dx?: number; dy?: number } }
  /** 清空实例插槽内容，恢复母版默认内容 */
  | { type: "slot.clear"; params: { slotId: NodeId } }
  /** 从母版图层创建组件属性 */
  | { type: "property.define"; params: { componentId: NodeId; targetMainId: NodeId; id: string; type: "text" | "boolean" | "instance"; name?: string } }
  /** 只改显示名，属性 id 与实例值不变 */
  | { type: "property.rename"; params: { componentId: NodeId; propertyId: string; name: string } }
  | { type: "property.delete"; params: { componentId: NodeId; propertyId: string } }
  /** 设置或清除实例属性值；null 表示回落母版 */
  | { type: "property.set"; params: { instanceId: NodeId; propertyId: string; value: string | boolean | NodeId | null } }
  /** 把 2+ 根级主组件组成组件集合（ADR-0038） */
  | { type: "variant.combine"; params: { nodeIds: NodeId[]; setId: NodeId } }
  /** 复制一个现有变体并写入新的属性组合；idMap 覆盖整棵子树 */
  | {
      type: "variant.add";
      params: {
        setId: NodeId;
        sourceComponentId: NodeId;
        values: Record<string, string>;
        componentId: NodeId;
        idMap: Record<NodeId, NodeId>;
      };
    }
  /** 实例切换变体：保留几何、属性值与同名覆盖 */
  | { type: "variant.set"; params: { instanceId: NodeId; values: Record<string, string> } }
  /** 重命名变体属性或某个值，批量同步映射键与变体名 */
  | {
      type: "variant.updateProperty";
      params: { setId: NodeId; propertyId: string; name?: string; renameValue?: { from: string; to: string } };
    }
  /** 删除变体；有实例引用时拒绝 */
  | { type: "variant.remove"; params: { setId: NodeId; componentId: NodeId } }
  /** 删除某个属性值及其所有变体；有实例引用时整体拒绝 */
  | { type: "variant.removeValue"; params: { setId: NodeId; propertyId: string; value: string } }
  /** 直接把实例换成另一个组件（保留位置、同名插槽内容） */
  | { type: "instance.swap"; params: { instanceId: NodeId; componentId: NodeId } }
  /** 实例脱离为普通画板；嵌套实例与插槽内容保留 */
  | { type: "component.detach"; params: { instanceId: NodeId } }
  | {
      type: "token.define";
      params: { path: string; tokenType: TokenType; value: TokenValue; darkValue?: TokenValue | null };
    }
  /** 删除 Token（新建的 Token 撤销时用它回滚，避免留下孤儿条目） */
  | { type: "token.delete"; params: { path: string } }
  /** 改名是原子操作：token 条目与所有节点引用一起改，只占一步撤销 */
  | { type: "token.rename"; params: { from: string; to: string } }
  /** 创建页面分组（可选同时归入一批已有页面） */
  | { type: "pageGroup.create"; params: { group: PageGroup; index?: number; pageIds?: NodeId[] } }
  /** 更新页面分组属性（改名、改色、显隐、锁定、默认画板尺寸等） */
  | { type: "pageGroup.update"; params: { groupId: PageGroupId; patch: Partial<Omit<PageGroup, "id">> } }
  /** 删除页面分组：ungroup 仅解散（保留页面），deletePages 连同组内页面一起删除 */
  | { type: "pageGroup.delete"; params: { groupId: PageGroupId; mode?: "ungroup" | "deletePages" } }
  /** 调整页面分组排序 */
  | { type: "pageGroup.reorder"; params: { groupId: PageGroupId; index: number } }
  /** 将若干页面归入指定分组（null 表示移出到未分组） */
  | { type: "pageGroup.assignPages"; params: { pageIds: NodeId[]; groupId: PageGroupId | null } };

interface Inverse {
  cmd: Command;
  /** node.delete 的逆需要子树快照 */
  snapshot?: DocNode[];
}

export type ChangeListener = (state: DocState, changedIds: Set<NodeId>) => void;

/** 同步规划器产出的操作 → 普通命令（与 GUI/AI 走同一套 applyOne 与撤销记录）。 */
function syncOpToCommand(op: SyncOp): Command {
  switch (op.kind) {
    case "update":
      return { type: "node.update", params: { nodeId: op.nodeId, patch: op.patch } };
    case "create":
      return { type: "node.create", params: { nodes: op.nodes, parentId: op.parentId } };
    case "delete":
      return { type: "node.delete", params: { nodeId: op.nodeId } };
  }
}

export class DocStore {
  private state: DocState;
  private undoStack: Array<{ label: string; inverses: Inverse[]; revision: number }> = [];
  private redoStack: Array<{ label: string; inverses: Inverse[]; revision: number }> = [];
  /** 内容修订号：每条可撤销记录带一个；撤销/重做回到该记录时修订号也随之回到原值。 */
  private revisionSeq = 0;
  /** 进行中的事务：其内的 apply 不单独入栈，提交时合并成一条。 */
  private transaction: { label: string; inverses: Inverse[] } | null = null;
  /** 落盘时的内容修订号；与当前修订号一致即"干净"。 */
  private savedRevision = 0;
  private listeners = new Set<ChangeListener>();

  constructor(initial: DocState) {
    this.state = initial;
  }

  get doc(): DocState {
    return this.state;
  }

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(changed: Set<NodeId>): void {
    for (const fn of this.listeners) fn(this.state, changed);
  }

  private componentAncestorId(nodeId: NodeId): NodeId | null {
    let cur = this.state.nodes[nodeId]?.parentId;
    while (cur) {
      const node = this.state.nodes[cur];
      if (!node) return null;
      if (node.type === "component") return node.id;
      cur = node.parentId;
    }
    return null;
  }

  private slotsInComponent(componentId: NodeId): DocNode[] {
    const out: DocNode[] = [];
    walkSubtree(this.state, componentId, (n) => {
      if (n.type === "slot") out.push(n);
    });
    return out;
  }

  /** 删除母版结构时保护已填充的插槽内容。 */
  private assertSlotDeletionAllowed(nodeId: NodeId): void {
    const node = this.state.nodes[nodeId];
    if (!node || node.type === "component") return;
    const componentId = this.componentAncestorId(nodeId);
    if (!componentId) return;
    const slots: NodeId[] = [];
    walkSubtree(this.state, nodeId, (n) => {
      if (n.type === "slot") slots.push(n.id);
    });
    if (slots.length === 0) return;
    for (const candidate of Object.values(this.state.nodes)) {
      if (candidate.type !== "slot" || !candidate.slotFilled) continue;
      if (candidate.mainId && slots.includes(candidate.mainId)) {
        const name = this.state.nodes[candidate.mainId]?.name ?? "";
        throw new AppError("core.slot.filled", { name });
      }
    }
  }

  private expandSlotCreate(cmd: Extract<Command, { type: "slot.create" }>): Command[] {
    const node = this.state.nodes[cmd.params.nodeId];
    if (!node) throw new Error(`节点 ${cmd.params.nodeId} 不存在`);
    if (node.type !== "frame" && node.type !== "group") throw new AppError("core.slot.onlyContainer");
    if (findOverrideOwner(this.state, node.id)) throw new AppError("core.slot.instanceInterior");
    const componentId = this.componentAncestorId(node.id);
    if (!componentId) throw new AppError("core.slot.mustBeMain");

    // 插槽不能嵌套插槽
    let cur: DocNode | undefined = node.parentId ? this.state.nodes[node.parentId] : undefined;
    while (cur) {
      if (cur.type === "slot") throw new AppError("core.slot.nested");
      cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
    }
    let nested = false;
    walkSubtree(this.state, node.id, (n) => {
      if (n.id !== node.id && n.type === "slot") nested = true;
    });
    if (nested) throw new AppError("core.slot.nested");

    const used = new Set(
      this.slotsInComponent(componentId)
        .filter((s) => s.id !== node.id)
        .map((s) => s.name),
    );
    let name = cmd.params.name;
    if (name !== undefined) {
      if (used.has(name)) throw new AppError("core.slot.nameExists", { name });
    } else {
      let i = 1;
      while (used.has(`插槽 ${i}`)) i += 1;
      name = `插槽 ${i}`;
    }
    return [{ type: "node.update", params: { nodeId: node.id, patch: { type: "slot", name } } }];
  }

  private expandSlotFill(cmd: Extract<Command, { type: "slot.fill" }>): Command[] {
    const slot = this.state.nodes[cmd.params.slotId];
    if (!slot || slot.type !== "slot") throw new Error(`插槽 ${cmd.params.slotId} 不存在`);
    if (!findOverrideOwner(this.state, slot.id)) throw new AppError("core.slot.onlyInstance");
    if (cmd.params.nodeIds.length === 0) return [];

    const out: Command[] = [];
    // 第一次填充：默认内容整体让位
    if (!slot.slotFilled) {
      for (const childId of [...slot.children]) {
        out.push({ type: "node.delete", params: { nodeId: childId } });
      }
      out.push({ type: "node.update", params: { nodeId: slot.id, patch: { slotFilled: true } } });
    }

    const rect = worldRect(this.state, slot.id);
    if (!rect) throw new Error("插槽没有有效几何");
    const dx = cmd.params.dx ?? 0;
    const dy = cmd.params.dy ?? 0;
    const seen = new Set<NodeId>();
    for (const id of cmd.params.nodeIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const node = this.state.nodes[id];
      if (!node) throw new Error(`节点 ${id} 不存在`);
      if (id === slot.id) continue;
      // 不能把祖先拖进自己的后代
      let cur: DocNode | undefined = slot;
      while (cur) {
        if (cur.id === id) throw new Error("不能把节点填进自己的后代");
        cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
      }
      if (node.parentId === slot.id) continue;
      const nodeRect = worldRect(this.state, id);
      if (!nodeRect) continue;
      out.push({
        type: "node.reparent",
        params: {
          nodeId: id,
          parentId: slot.id,
          x: nodeRect.x + dx - rect.x,
          y: nodeRect.y + dy - rect.y,
        },
      });
    }
    return out;
  }

  private expandSlotClear(cmd: Extract<Command, { type: "slot.clear" }>): Command[] {
    const slot = this.state.nodes[cmd.params.slotId];
    if (!slot || slot.type !== "slot") throw new Error(`插槽 ${cmd.params.slotId} 不存在`);
    if (!findOverrideOwner(this.state, slot.id)) throw new Error("只能清空实例里的插槽");
    const master = slot.mainId ? this.state.nodes[slot.mainId] : null;
    if (!master || master.type !== "slot") throw new Error("找不到插槽的母版");

    const out: Command[] = [];
    for (const childId of [...slot.children]) {
      out.push({ type: "node.delete", params: { nodeId: childId } });
    }
    out.push({ type: "node.update", params: { nodeId: slot.id, patch: { slotFilled: false } } });
    for (const nodes of buildSlotDefaultRoots(this.state, slot.id, master)) {
      out.push({ type: "node.create", params: { nodes, parentId: slot.id } });
    }
    return out;
  }

  /** 在未填充的实例插槽里新建节点/实例：默认内容让位，槽标记为已填充。 */
  private expandSlotPreInsert(parentId: NodeId | null | undefined, cmd: Command): Command[] {
    if (!parentId) return [cmd];
    const slot = this.state.nodes[parentId];
    if (!slot || slot.type !== "slot" || slot.slotFilled) return [cmd];
    if (!findOverrideOwner(this.state, slot.id)) return [cmd];
    const out: Command[] = [];
    for (const childId of [...slot.children]) {
      out.push({ type: "node.delete", params: { nodeId: childId } });
    }
    out.push({ type: "node.update", params: { nodeId: slot.id, patch: { slotFilled: true } } });
    out.push(cmd);
    return out;
  }

  private expandPropertyDefine(cmd: Extract<Command, { type: "property.define" }>): Command[] {
    const component = this.state.nodes[cmd.params.componentId];
    if (!component || component.type !== "component") throw new Error("组件不存在");
    const target = this.state.nodes[cmd.params.targetMainId];
    if (!target) throw new Error("目标图层不存在");
    if (target.mainId && target.type !== "instance") throw new Error("不能给嵌套实例内部的图层创建属性");
    let inside = false;
    walkSubtree(this.state, component.id, (n) => {
      if (n.id === target.id) inside = true;
    });
    if (!inside) throw new Error("属性目标必须位于主组件内");

    const defs = component.propertyDefs ?? [];
    if (defs.some((d) => d.id === cmd.params.id)) throw new Error("属性 id 已存在");
    const key = nodeKey(target);
    if (defs.some((d) => d.targetMainId === key)) throw new Error("该图层已经有组件属性");
    if (cmd.params.type === "text" && target.type !== "text") throw new Error("文本属性只能绑定文本图层");
    if (cmd.params.type === "instance" && target.type !== "instance") {
      throw new Error("实例替换属性只能绑定嵌套实例");
    }

    const used = new Set(defs.map((d) => d.name));
    let name = cmd.params.name;
    if (name === undefined) {
      const base = target.name || "属性";
      name = base;
      let i = 2;
      while (used.has(name)) name = `${base} ${i++}`;
    } else if (used.has(name)) {
      throw new Error(`属性名 "${name}" 已存在`);
    }

    const def: ComponentPropertyDef = {
      id: cmd.params.id,
      name,
      type: cmd.params.type,
      targetMainId: key,
    };
    const out: Command[] = [
      { type: "node.update", params: { nodeId: component.id, patch: { propertyDefs: [...defs, def] } } },
    ];

    // 属性优先：清掉该字段上已有的覆盖，避免删除属性后旧覆盖复活
    const field = def.type === "text" ? "text" : def.type === "boolean" ? "visible" : "componentId";
    for (const inst of Object.values(this.state.nodes)) {
      if (inst.type !== "instance" || inst.componentId !== component.id) continue;
      const current = inst.overrides?.[key];
      if (!current || !(field in current)) continue;
      const nextPatch = { ...current };
      delete (nextPatch as Record<string, unknown>)[field];
      const nextOverrides = { ...(inst.overrides ?? {}) };
      if (Object.keys(nextPatch).length) nextOverrides[key] = nextPatch;
      else delete nextOverrides[key];
      out.push({
        type: "node.update",
        params: {
          nodeId: inst.id,
          patch: { overrides: Object.keys(nextOverrides).length ? nextOverrides : undefined },
        },
      });
    }
    return out;
  }

  private expandPropertyRename(cmd: Extract<Command, { type: "property.rename" }>): Command[] {
    const component = this.state.nodes[cmd.params.componentId];
    if (!component || component.type !== "component") throw new Error("组件不存在");
    const defs = component.propertyDefs ?? [];
    const def = defs.find((d) => d.id === cmd.params.propertyId);
    if (!def) throw new Error("属性不存在");
    const name = cmd.params.name.trim();
    if (!name) throw new Error("属性名不能为空");
    if (defs.some((d) => d.id !== def.id && d.name === name)) throw new Error(`属性名 "${name}" 已存在`);
    return [
      {
        type: "node.update",
        params: {
          nodeId: component.id,
          patch: { propertyDefs: defs.map((d) => (d.id === def.id ? { ...d, name } : d)) },
        },
      },
    ];
  }

  private expandPropertyDelete(cmd: Extract<Command, { type: "property.delete" }>): Command[] {
    const component = this.state.nodes[cmd.params.componentId];
    if (!component || component.type !== "component") throw new Error("组件不存在");
    const defs = component.propertyDefs ?? [];
    const def = defs.find((d) => d.id === cmd.params.propertyId);
    if (!def) throw new Error("属性不存在");
    const nextDefs = defs.filter((d) => d.id !== def.id);
    const out: Command[] = [
      {
        type: "node.update",
        params: { nodeId: component.id, patch: { propertyDefs: nextDefs.length ? nextDefs : undefined } },
      },
    ];
    for (const inst of Object.values(this.state.nodes)) {
      if (inst.type !== "instance" || inst.componentId !== component.id) continue;
      if (!inst.propValues || !(def.id in inst.propValues)) continue;
      const nextValues = { ...inst.propValues };
      delete nextValues[def.id];
      out.push({
        type: "node.update",
        params: {
          nodeId: inst.id,
          patch: { propValues: Object.keys(nextValues).length ? nextValues : undefined },
        },
      });
    }
    return out;
  }

  private expandPropertySet(cmd: Extract<Command, { type: "property.set" }>): Command[] {
    const instance = this.state.nodes[cmd.params.instanceId];
    if (!instance || instance.type !== "instance" || !instance.componentId) throw new Error("实例不存在");
    const component = this.state.nodes[instance.componentId];
    const def = component?.type === "component" ? component.propertyDefs?.find((d) => d.id === cmd.params.propertyId) : undefined;
    if (!def) throw new Error("属性不存在");

    const value = cmd.params.value;
    if (value !== null) {
      if (def.type === "text" && typeof value !== "string") throw new Error("文本属性需要字符串");
      if (def.type === "boolean" && typeof value !== "boolean") throw new Error("布尔属性需要布尔值");
      if (def.type === "instance") {
        const next = this.state.nodes[String(value)];
        if (!next || next.type !== "component") throw new Error("实例替换需要有效组件");
      }
    }

    const out: Command[] = [];
    const nextValues = { ...(instance.propValues ?? {}) };
    if (value === null) delete nextValues[def.id];
    else nextValues[def.id] = value;
    out.push({
      type: "node.update",
      params: {
        nodeId: instance.id,
        patch: { propValues: Object.keys(nextValues).length ? nextValues : undefined },
      },
    });

    const target = findInstanceNodeByKey(this.state, instance, def.targetMainId);
    if (!target) return out;
    const master = this.state.nodes[def.targetMainId];
    if (def.type === "text") {
      out.push({
        type: "node.update",
        params: { nodeId: target.id, patch: { text: value === null ? master?.text : String(value) } },
      });
    } else if (def.type === "boolean") {
      out.push({
        type: "node.update",
        params: {
          nodeId: target.id,
          patch: { visible: value === null ? (master ? master.visible : true) : Boolean(value) },
        },
      });
    } else if (target.type === "instance") {
      const nextComponentId = value === null ? master?.componentId : String(value);
      if (!nextComponentId) return out;
      if (wouldCreateComponentCycle(this.state, nextComponentId, target.parentId ?? "")) {
        throw new Error("实例替换会形成组件循环");
      }
      if (target.componentId !== nextComponentId) {
        for (const op of planSwapInstanceClone(this.state, target, nextComponentId)) {
          out.push(syncOpToCommand(op));
        }
      }
    }
    return out;
  }

  private expandInstanceSwap(cmd: Extract<Command, { type: "instance.swap" }>): Command[] {
    const instance = this.state.nodes[cmd.params.instanceId];
    if (!instance || instance.type !== "instance") throw new Error("实例不存在");
    const component = this.state.nodes[cmd.params.componentId];
    if (!component || component.type !== "component") throw new Error("目标组件不存在");
    const outer = findOuterOverrideOwner(this.state, instance.id);
    if (outer) {
      const defs = this.state.nodes[outer.owner.componentId ?? ""]?.propertyDefs ?? [];
      if (defs.some((d) => d.targetMainId === outer.key && d.type === "instance")) {
        throw new Error("该实例的组件由组件属性控制，请修改属性值");
      }
    }
    if (instance.componentId === component.id) return [];
    if (wouldCreateComponentCycle(this.state, component.id, instance.parentId ?? "")) {
      throw new Error("实例替换会形成组件循环");
    }
    return planSwapInstanceClone(this.state, instance, component.id).map(syncOpToCommand);
  }

  private isDescendantOf(nodeId: NodeId, ancestorId: NodeId): boolean {
    let cur = this.state.nodes[nodeId]?.parentId;
    while (cur) {
      if (cur === ancestorId) return true;
      cur = this.state.nodes[cur]?.parentId ?? null;
    }
    return false;
  }

  /** 脱离：实例根转画板；插槽转画板（空槽删除）；嵌套实例保留。 */
  private expandDetach(instanceId: NodeId): Command[] {
    const instance = this.state.nodes[instanceId];
    if (!instance || instance.type !== "instance") throw new Error("实例不存在");
    const out: Command[] = [
      {
        type: "node.update",
        params: {
          nodeId: instance.id,
          patch: {
            type: "frame",
            componentId: undefined,
            mainId: undefined,
            overrides: undefined,
            propValues: undefined,
            slotFilled: undefined,
          },
        },
      },
    ];
    const visit = (parentId: NodeId): void => {
      const parent = this.state.nodes[parentId];
      if (!parent) return;
      for (const childId of [...parent.children]) {
        const child = this.state.nodes[childId];
        if (!child) continue;
        if (child.type === "instance") {
          // 嵌套实例保持为实例，但不再属于外层实例树
          out.push({ type: "node.update", params: { nodeId: child.id, patch: { mainId: child.componentId, slotFilled: undefined } } });
          continue;
        }
        if (child.type === "slot") {
          if (child.children.length === 0) {
            out.push({ type: "node.delete", params: { nodeId: child.id } });
            continue;
          }
          out.push({
            type: "node.update",
            params: { nodeId: child.id, patch: { type: "frame", slotFilled: undefined, mainId: undefined } },
          });
        } else {
          out.push({ type: "node.update", params: { nodeId: child.id, patch: { mainId: undefined, slotFilled: undefined } } });
        }
        visit(child.id);
      }
    };
    visit(instance.id);
    return out;
  }

  /** 删除组件/页面时，先把引用它们的实例脱离、指向页面的链接清掉，再删除。 */
  private expandDelete(cmd: Extract<Command, { type: "node.delete" }>): Command[] {
    const node = this.state.nodes[cmd.params.nodeId];
    if (!node) return [cmd];
    const out: Command[] = [];
    if (node.type === "page") out.push(...this.expandPageLinkCleanup(node.id));

    // 变体：有实例引用时拒绝；没有则顺手清掉集合里的映射
    const set = node.type === "component" && node.parentId ? this.state.nodes[node.parentId] : null;
    if (set?.type === "componentSet") {
      const used = Object.values(this.state.nodes).some(
        (entry) => entry.type === "instance" && entry.componentId === node.id,
      );
      if (used) throw new Error(`变体「${node.name}」仍有实例引用，不能删除`);
      const nextMap: Record<NodeId, NodeId> = {};
      for (const [key, id] of Object.entries(set.variantMap ?? {})) {
        if (id !== node.id) nextMap[key] = id;
      }
      out.push({ type: "node.update", params: { nodeId: set.id, patch: { variantMap: nextMap } } });
    }

    const components = new Set<NodeId>();
    if (node.type === "component") components.add(node.id);
    walkSubtree(this.state, node.id, (n) => {
      if (n.id !== node.id && n.type === "component") components.add(n.id);
    });
    if (components.size === 0) {
      out.push(cmd);
      return out;
    }

    const detached = new Set<NodeId>();
    for (const componentId of components) {
      for (const instance of Object.values(this.state.nodes)) {
        if (instance.type !== "instance" || instance.componentId !== componentId) continue;
        if (detached.has(instance.id)) continue;
        if (instance.id === node.id || this.isDescendantOf(instance.id, node.id)) continue;
        detached.add(instance.id);
        out.push(...this.expandDetach(instance.id));
      }
    }
    out.push(cmd);
    return out;
  }

  /**
   * 高阶命令展开：component.create 变成基础命令（create/update/reparent），
   * 这样撤销、原子校验与同步都复用现有机制，不需要专门的逆命令。
   */
  private expand(list: Command[]): Command[] {
    const usedNames = new Set(
      Object.values(this.state.nodes)
        .filter((n) => n.type === "component")
        .map((n) => n.name),
    );
    const nameFor = (explicit?: string): string => {
      if (explicit) {
        usedNames.add(explicit);
        return explicit;
      }
      let i = 1;
      while (usedNames.has(`组件 ${i}`)) i += 1;
      const name = `组件 ${i}`;
      usedNames.add(name);
      return name;
    };
    const out: Command[] = [];
    for (const cmd of list) {
      if (cmd.type === "component.create") out.push(...this.expandComponentCreate(cmd, nameFor));
      else if (cmd.type === "node.duplicate") {
        for (const id of cmd.params.nodeIds) {
          const node = this.state.nodes[id];
          if (node?.type !== "component" || !node.parentId) continue;
          if (this.state.nodes[node.parentId]?.type === "componentSet") {
            throw new Error("变体不能用普通复制；请在组件面板或右键菜单里「复制为新变体」");
          }
        }
        out.push(...expandDuplicate(this.state, cmd.params));
      }
      else if (cmd.type === "node.reorder") out.push(...expandReorder(this.state, cmd.params));
      else if (cmd.type === "node.align") out.push(...expandAlign(this.state, cmd.params));
      else if (cmd.type === "node.distribute") out.push(...expandDistribute(this.state, cmd.params));
      else if (cmd.type === "node.group") out.push(...expandGroup(this.state, cmd.params));
      else if (cmd.type === "node.ungroup") out.push(...expandUngroup(this.state, cmd.params));
      else if (cmd.type === "node.scale") out.push(...expandScale(this.state, cmd.params));
      else if (cmd.type === "node.rotate") out.push(...expandRotate(this.state, cmd.params));
      else if (
        cmd.type === "boolean.union" ||
        cmd.type === "boolean.subtract" ||
        cmd.type === "boolean.intersect" ||
        cmd.type === "boolean.exclude"
      ) {
        out.push(...expandBoolean(this.state, booleanOpOf(cmd.type), cmd.params));
      }
      else if (cmd.type === "node.convertToPath") out.push(...expandConvertToPath(this.state, cmd.params));
      else if (cmd.type === "instance.resetOverride") {
        const plan = planOverrideReset(
          this.state,
          cmd.params.instanceId,
          cmd.params.mainId,
          cmd.params.fields,
        );
        for (const swap of plan.swaps) {
          const target = this.state.nodes[swap.nodeId];
          if (target?.type === "instance" && target.componentId !== swap.componentId) {
            for (const op of planSwapInstanceClone(this.state, target, swap.componentId)) {
              out.push(syncOpToCommand(op));
            }
          }
        }
        for (const op of plan.ops) {
          out.push({ type: "node.update", params: { nodeId: op.nodeId, patch: op.patch } });
        }
      } else if (cmd.type === "slot.create") out.push(...this.expandSlotCreate(cmd));
      else if (cmd.type === "slot.fill") out.push(...this.expandSlotFill(cmd));
      else if (cmd.type === "slot.clear") out.push(...this.expandSlotClear(cmd));
      else if (cmd.type === "property.define") out.push(...this.expandPropertyDefine(cmd));
      else if (cmd.type === "property.rename") out.push(...this.expandPropertyRename(cmd));
      else if (cmd.type === "property.delete") out.push(...this.expandPropertyDelete(cmd));
      else if (cmd.type === "property.set") out.push(...this.expandPropertySet(cmd));
      else if (cmd.type === "variant.combine") out.push(...planVariantCombine(this.state, cmd.params));
      else if (cmd.type === "variant.add") out.push(...planVariantAdd(this.state, cmd.params));
      else if (cmd.type === "variant.set") out.push(...planVariantSet(this.state, cmd.params));
      else if (cmd.type === "variant.updateProperty") out.push(...planVariantUpdateProperty(this.state, cmd.params));
      else if (cmd.type === "variant.remove") out.push(...planVariantRemove(this.state, cmd.params));
      else if (cmd.type === "variant.removeValue") out.push(...planVariantRemoveValue(this.state, cmd.params));
      else if (cmd.type === "instance.swap") out.push(...this.expandInstanceSwap(cmd));
      else if (cmd.type === "component.detach") out.push(...this.expandDetach(cmd.params.instanceId));
      else if (cmd.type === "node.delete") out.push(...this.expandDelete(cmd));
      else if (cmd.type === "node.reparent") {
        // 换父级离开页面子树（进主组件、多选转组件）时链接失效，先清掉
        out.push(...this.expandLinkStrip(cmd.params.nodeId, cmd.params.parentId));
        out.push(cmd);
      }
      else if (cmd.type === "node.create") out.push(...this.expandSlotPreInsert(cmd.params.parentId, cmd));
      else if (cmd.type === "instance.create") out.push(...this.expandSlotPreInsert(cmd.params.parentId, cmd));
      else if (cmd.type === "pageGroup.create" || cmd.type === "pageGroup.delete" || cmd.type === "pageGroup.assignPages") {
        validatePageGroupCommand(this.state, cmd);
        for (const sub of expandPageGroupCommand(this.state, cmd)) {
          if (sub.type === "node.delete") out.push(...this.expandDelete(sub));
          else out.push(sub);
        }
      }
      else out.push(cmd);
    }
    return out;
  }

  private pageOf(nodeId: NodeId): DocNode | null {
    let cur: DocNode | undefined = this.state.nodes[nodeId];
    while (cur && cur.type !== "page") {
      cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
    }
    return cur ?? null;
  }

  private hasComponentAncestor(nodeId: NodeId): boolean {
    let cur = this.state.nodes[nodeId]?.parentId;
    while (cur) {
      const node = this.state.nodes[cur];
      if (!node) return false;
      if (node.type === "component") return true;
      cur = node.parentId;
    }
    return false;
  }

  private hasInstanceAncestor(nodeId: NodeId): boolean {
    let cur = this.state.nodes[nodeId]?.parentId;
    while (cur) {
      const node = this.state.nodes[cur];
      if (!node) return false;
      if (node.type === "instance") return true;
      cur = node.parentId;
    }
    return false;
  }

  /**
   * 换父级离开页面子树时（拖进主组件、多选转组件包壳），清掉子树里的原型链接：
   * 主组件没有播放环境，留着只会变成永远不触发的死链接。
   */
  private expandLinkStrip(nodeId: NodeId, parentId: NodeId | null): Command[] {
    if (allowsLinksAt(this.state, parentId)) return [];
    return linkStripTargets(this.state, nodeId).map((id) => ({
      type: "node.update",
      params: { nodeId: id, patch: { interactions: undefined } },
    }));
  }

  /** 删除页面前，清掉所有指向它的链接（同一事务，撤销可原样还原）。 */
  private expandPageLinkCleanup(pageId: NodeId): Command[] {
    return linkCleanupForPage(this.state, pageId).map((item) => ({
      type: "node.update",
      params: { nodeId: item.nodeId, patch: { interactions: item.interactions } },
    }));
  }

  private expandComponentCreate(
    cmd: Extract<Command, { type: "component.create" }>,
    nameFor: (explicit?: string) => string,
  ): Command[] {
    const ids = [...new Set(cmd.params.nodeIds)];
    if (ids.length === 0) throw new Error("请选择要转成组件的节点");
    for (const id of ids) {
      const node = this.state.nodes[id];
      if (!node) throw new Error(`节点 ${id} 不存在`);
      if (node.type === "page") throw new Error("页面不能转成组件");
      if (node.type === "component") throw new Error("组件不能嵌套组件");
      if (this.hasComponentAncestor(id)) throw new Error("组件不能嵌套组件");
      if (this.hasInstanceAncestor(id)) throw new Error("实例内部不能创建组件");
    }

    // 选区里同时包含祖先与后代时，只处理最外层节点
    const set = new Set(ids);
    const top = ids.filter((id) => {
      let cur = this.state.nodes[id].parentId;
      while (cur) {
        if (set.has(cur)) return false;
        cur = this.state.nodes[cur]?.parentId ?? null;
      }
      return true;
    });

    const page = this.pageOf(top[0]);
    if (!page) throw new Error("节点必须位于页面内");
    if (top.some((id) => this.pageOf(id)?.id !== page.id)) throw new Error("选区必须位于同一页面");
    const name = nameFor(cmd.params.name);

    // 单个画板/分组：原地转换，但主组件属于文档根（ADR-0025）。
    // 提到根时坐标换成世界坐标，画面位置不变。
    if (top.length === 1) {
      const node = this.state.nodes[top[0]];
      if (node.type === "frame" || node.type === "group") {
        const r = worldRect(this.state, node.id)!;
        return [
          // 主组件没有播放环境：转组件前把子树里的原型链接清掉，避免留死链接
          ...this.expandLinkStrip(node.id, null),
          { type: "node.reparent", params: { nodeId: node.id, parentId: null, x: r.x, y: r.y } },
          { type: "node.update", params: { nodeId: node.id, patch: { type: "component", name } } },
        ];
      }
    }

    // 其余情况：按选区并集包一层主组件，再把节点重定父级进去
    const componentId = cmd.params.componentId;
    if (!componentId) throw new Error("多选创建组件需要提供 componentId");
    if (this.state.nodes[componentId]) throw new Error(`节点 ${componentId} 已存在`);
    const rects = top.map((id) => worldRect(this.state, id)!);
    const left = Math.min(...rects.map((r) => r.x));
    const topY = Math.min(...rects.map((r) => r.y));
    const right = Math.max(...rects.map((r) => r.x + r.width));
    const bottom = Math.max(...rects.map((r) => r.y + r.height));
    const component = createNode("component", {
      id: componentId,
      name,
      parentId: null,
      x: left,
      y: topY,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - topY),
      style: {},
    });
    const out: Command[] = [{ type: "node.create", params: { nodes: [component], parentId: null } }];
    // 多选包壳同样是「进入主组件」：先清掉子树里的链接
    for (const id of top) out.push(...this.expandLinkStrip(id, null));
    for (const id of top) {
      const r = worldRect(this.state, id)!;
      out.push({
        type: "node.reparent",
        params: { nodeId: id, parentId: componentId, x: r.x - left, y: r.y - topY },
      });
    }
    return out;
  }

  /** 命令执行前：把受影响的组件收集起来（删除命令依赖删除前的树）。 */
  private collectAffected(cmd: Command, out: Set<NodeId>): void {
    switch (cmd.type) {
      case "node.create":
        this.collectComponents(cmd.params.parentId, out);
        break;
      case "node.update":
      case "node.delete":
        this.collectComponents(cmd.params.nodeId, out);
        break;
      case "node.reparent":
        this.collectComponents(cmd.params.nodeId, out);
        this.collectComponents(cmd.params.parentId, out);
        break;
      case "instance.create":
        this.collectComponents(cmd.params.parentId, out);
        break;
      default:
        break;
    }
  }

  private collectComponents(nodeId: NodeId | null | undefined, out: Set<NodeId>): void {
    let cur = nodeId ? this.state.nodes[nodeId] : undefined;
    while (cur) {
      if (cur.type === "component") out.add(cur.id);
      cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
    }
  }

  /** 删除母版节点时，清掉指向它的组件属性与实例值。 */
  private collectPropertyCleanup(list: Command[]): Array<{ componentId: NodeId; keys: Set<NodeId> }> {
    const out: Array<{ componentId: NodeId; keys: Set<NodeId> }> = [];
    for (const cmd of list) {
      if (cmd.type !== "node.delete") continue;
      const node = this.state.nodes[cmd.params.nodeId];
      if (!node || node.type === "component") continue;
      const componentId = this.componentAncestorId(cmd.params.nodeId);
      if (!componentId) continue;
      const keys = new Set<NodeId>();
      walkSubtree(this.state, cmd.params.nodeId, (n) => keys.add(nodeKey(n)));
      if (keys.size) out.push({ componentId, keys });
    }
    return out;
  }

  private cleanupDeletedProperties(
    plans: Array<{ componentId: NodeId; keys: Set<NodeId> }>,
    affected: Set<NodeId>,
    changed: Set<NodeId>,
    inverses: Inverse[],
  ): void {
    for (const plan of plans) {
      const component = this.state.nodes[plan.componentId];
      if (!component || component.type !== "component") continue;
      const defs = component.propertyDefs ?? [];
      const removed = defs.filter((d) => plan.keys.has(d.targetMainId));
      if (removed.length === 0) continue;
      const nextDefs = defs.filter((d) => !plan.keys.has(d.targetMainId));
      inverses.unshift(
        this.applyOne(
          {
            type: "node.update",
            params: { nodeId: component.id, patch: { propertyDefs: nextDefs.length ? nextDefs : undefined } },
          },
          changed,
        ),
      );
      this.collectComponents(component.id, affected);
      const ids = new Set(removed.map((d) => d.id));
      for (const inst of Object.values(this.state.nodes)) {
        if (inst.type !== "instance" || inst.componentId !== component.id || !inst.propValues) continue;
        const next = { ...inst.propValues };
        let dirty = false;
        for (const id of ids) {
          if (id in next) {
            delete next[id];
            dirty = true;
          }
        }
        if (!dirty) continue;
        inverses.unshift(
          this.applyOne(
            {
              type: "node.update",
              params: {
                nodeId: inst.id,
                patch: { propValues: Object.keys(next).length ? next : undefined },
              },
            },
            changed,
          ),
        );
      }
    }
  }

  /**
   * 自动覆盖记录：编辑实例内部字段后，按字段比对母版并写入/清除覆盖。
   * 覆盖表本身的变化是普通 node.update，随同一个撤销条目回滚。
   */
  private recordOverrides(
    list: Command[],
    affected: Set<NodeId>,
    changed: Set<NodeId>,
    inverses: Inverse[],
  ): void {
    for (const cmd of list) {
      if (cmd.type !== "node.update") continue;
      const keys = Object.keys(cmd.params.patch);
      if (keys.length > 0 && keys.every((k) => k === "overrides")) continue;
      const node = this.state.nodes[cmd.params.nodeId];
      if (!node) continue;

      if (node.type === "instance") {
        if (node.componentId) {
          this.writeOverride(node, node.componentId, computeSelfOverride(this.state, node.id), affected, changed, inverses);
        }
        const outer = findOuterOverrideOwner(this.state, node.id);
        if (outer) {
          this.writeOverride(outer.owner, outer.key, computeOuterOverride(this.state, node.id), affected, changed, inverses);
        }
        continue;
      }

      const info = findOverrideOwner(this.state, node.id);
      if (!info) continue;
      this.writeOverride(info.owner, info.key, computeOverridePatch(this.state, node.id), affected, changed, inverses);
    }
  }

  private writeOverride(
    owner: DocNode,
    key: NodeId,
    patch: ReturnType<typeof computeOverridePatch>,
    affected: Set<NodeId>,
    changed: Set<NodeId>,
    inverses: Inverse[],
  ): void {
    if (!key) return;
    const current = owner.overrides ?? {};
    const next = { ...current };
    if (patch) next[key] = patch;
    else delete next[key];
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    inverses.unshift(
      this.applyOne(
        {
          type: "node.update",
          params: {
            nodeId: owner.id,
            patch: { overrides: Object.keys(next).length ? next : undefined },
          },
        },
        changed,
      ),
    );
    this.collectComponents(owner.id, affected);
  }

  /**
   * 母版改动后的级联同步：按组件依赖顺序处理，被同步的实例如在另一个母版里，
   * 会把那个母版也加入队列。所有逆命令进同一个撤销条目。
   */
  private syncComponents(affected: Set<NodeId>, changed: Set<NodeId>, inverses: Inverse[]): void {
    if (affected.size === 0) return;
    for (const componentId of componentOrder(this.state)) {
      if (!affected.delete(componentId)) continue;
      this.syncComponent(componentId, affected, changed, inverses);
    }
  }

  private syncComponent(
    componentId: NodeId,
    affected: Set<NodeId>,
    changed: Set<NodeId>,
    inverses: Inverse[],
  ): void {
    const instances = Object.values(this.state.nodes)
      .filter((n) => n.type === "instance" && n.componentId === componentId)
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const instance of instances) {
      // 更早的同步可能已经删掉/换掉这个实例
      if (this.state.nodes[instance.id]?.type !== "instance") continue;
      for (const op of planInstanceSync(this.state, instance.id)) {
        if (op.kind === "delete") this.collectComponents(this.state.nodes[op.nodeId]?.parentId, affected);
        if (op.kind === "create") this.collectComponents(op.parentId, affected);
        inverses.unshift(this.applyOne(syncOpToCommand(op), changed));
        if (op.kind === "update") this.collectComponents(op.nodeId, affected);
      }
    }
  }

  /** 节点自身、任一祖先或所属页面分组是否锁定。 */
  private isLockedChain(nodeId: NodeId): boolean {
    let cur: DocNode | undefined = this.state.nodes[nodeId];
    while (cur) {
      if (cur.locked) return true;
      if (cur.type === "page" && isPageLockedByGroup(this.state, cur)) return true;
      cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
    }
    return false;
  }

  /**
   * 锁定校验只作用于「用户命令入口」：系统同步、布局写回与撤销回放走 applyOne，不经过这里。
   * 只允许对锁定节点修改 locked 本身。
   */
  private validateLocks(list: Command[]): void {
    for (const cmd of list) {
      switch (cmd.type) {
        case "node.update": {
          const node = this.state.nodes[cmd.params.nodeId];
          if (!node) break;
          const keys = Object.keys(cmd.params.patch);
          if (keys.length === 0) break;
          if (keys.every((k) => k === "locked")) break;
          if (this.isLockedChain(node.id)) throw new Error(`节点「${node.name}」已锁定`);
          break;
        }
        case "node.delete": {
          const node = this.state.nodes[cmd.params.nodeId];
          if (node && this.isLockedChain(node.id)) throw new Error(`节点「${node.name}」已锁定`);
          break;
        }
        case "node.create": {
          const parentId = cmd.params.parentId;
          if (parentId && this.isLockedChain(parentId)) throw new Error("不能修改已锁定节点的内容");
          break;
        }
        case "node.reparent": {
          const { nodeId, parentId } = cmd.params;
          if (this.isLockedChain(nodeId)) throw new Error("不能移动已锁定节点");
          if (parentId && this.isLockedChain(parentId)) throw new Error("不能修改已锁定节点的内容");
          break;
        }
        case "instance.create": {
          if (this.isLockedChain(cmd.params.parentId)) throw new Error("不能修改已锁定节点的内容");
          break;
        }
        case "pageGroup.delete": {
          const group = getPageGroup(this.state, cmd.params.groupId);
          if (group?.locked) throw new Error(`分组「${group.name}」已锁定`);
          break;
        }
        default:
          break;
      }
    }
  }

  /** 事务末尾的布局求解：结果写回与用户命令共用同一个撤销条目。 */
  private runLayoutPass(changed: Set<NodeId>, inverses: Inverse[]): void {
    const containers = collectLayoutContainers(this.state, changed);
    for (const id of containers) {
      const container = this.state.nodes[id];
      if (!container?.layout) continue;
      const solved = solveContainer(this.state, container);
      if (!solved) continue;
      for (const item of solved.items) {
        const child = this.state.nodes[item.id];
        if (!child) continue;
        const patch: Partial<DocNode> = {};
        for (const key of ["x", "y", "width", "height"] as const) {
          if (Math.abs((child[key] as number) - item[key]) > 0.001) patch[key] = item[key];
        }
        if (Object.keys(patch).length > 0) {
          inverses.unshift(this.applyOne({ type: "node.update", params: { nodeId: item.id, patch } }, changed));
        }
      }
      const box: Partial<DocNode> = {};
      if (Math.abs(container.width - solved.width) > 0.001) box.width = solved.width;
      if (Math.abs(container.height - solved.height) > 0.001) box.height = solved.height;
      if (Object.keys(box).length > 0) {
        inverses.unshift(this.applyOne({ type: "node.update", params: { nodeId: container.id, patch: box } }, changed));
      }
    }
  }

  /**
   * 批命令前置校验：applyOne 内会抛错的规则全部前移。
   * 保证「要么全成、要么全不成」——中途抛错不会留下已生效但没进撤销栈的改动。
   */
  private validateOne(
    cmd: Command,
    pending: Set<NodeId> = new Set(),
    pendingTypes: Map<NodeId, DocNode["type"]> = new Map(),
    deletedPages: ReadonlySet<NodeId> = new Set(),
  ): void {
    switch (cmd.type) {
      case "node.create": {
        for (const n of cmd.params.nodes) if (n.vector) validateVector(n.vector);
        // 链接与滚动：位置判断要按"这一批创建出来的节点"向上走（见 interaction.ts）
        assertNodeCreateLinks(this.state, cmd.params.nodes, cmd.params.parentId, pendingTypes, deletedPages);
        const rootNode = cmd.params.nodes[0];
        const components = cmd.params.nodes.filter((n) => n.type === "component");
        const sets = cmd.params.nodes.filter((n) => n.type === "componentSet");
        // 组件集合是单独的根节点：一批里最多一个、必须在首位、父级为根
        if (sets.length > 0 && (sets.length > 1 || rootNode?.type !== "componentSet" || cmd.params.parentId !== null)) {
          throw new Error("组件集合必须是单独的根节点");
        }
        const setBatch = rootNode?.type === "componentSet";
        // 主组件是单独的根节点：一批里最多一个，且必须在首位（组件集合的整树复制除外）
        if (!setBatch && components.length > 0 && (components.length > 1 || rootNode?.type !== "component")) {
          throw new Error("主组件必须是单独的根节点");
        }
        if (setBatch) {
          const byId = new Map(cmd.params.nodes.map((n) => [n.id, n]));
          for (const component of components) {
            let cur = component.parentId;
            let inside = false;
            while (cur) {
              if (cur === rootNode.id) {
                inside = true;
                break;
              }
              cur = byId.get(cur)?.parentId ?? null;
            }
            if (!inside) throw new Error("组件集合只能包含主组件");
          }
          // 集合的直接子节点只能是主组件（整树复制/粘贴时也守住）
          for (const childId of rootNode.children) {
            const child = byId.get(childId) ?? this.state.nodes[childId];
            if (child && child.type !== "component") throw new Error("组件集合只能包含主组件");
          }
        }
        // 根节点只有页面、主组件与组件集合（ADR-0025 / ADR-0038）
        if (cmd.params.parentId === null) {
          if (rootNode && !isRootNodeType(rootNode.type)) {
            throw new Error("文档根节点只放页面与主组件或组件集合");
          }
          break;
        }
        // 主组件只能放在根或组件集合里
        if (components.length > 0) {
          const parentType = this.state.nodes[cmd.params.parentId]?.type ?? pendingTypes.get(cmd.params.parentId);
          if (parentType !== "componentSet") throw new Error("主组件必须放在文档根节点或组件集合里");
        }
        {
          const parentType = this.state.nodes[cmd.params.parentId]?.type ?? pendingTypes.get(cmd.params.parentId);
          if (parentType === "componentSet" && rootNode?.type !== "component") {
            throw new Error("组件集合只能包含主组件");
          }
        }
        break;
      }
      case "node.update":
        if (cmd.params.patch.vector) validateVector(cmd.params.patch.vector as VectorPath);
        assertNodeUpdateLinks(this.state, cmd.params.nodeId, cmd.params.patch, pendingTypes, deletedPages);
        {
          const node = this.state.nodes[cmd.params.nodeId];
          const patch = cmd.params.patch;
          if (node?.type === "slot" && patch.name !== undefined && patch.type === undefined) {
            const componentId = this.componentAncestorId(node.id);
            if (componentId) {
              const used = this.slotsInComponent(componentId)
                .filter((s) => s.id !== node.id)
                .map((s) => s.name);
              if (used.includes(String(patch.name))) {
                throw new AppError("core.slot.nameExists", { name: String(patch.name) });
              }
            }
          }
        }
        break;
      case "node.delete":
        this.assertSlotDeletionAllowed(cmd.params.nodeId);
        break;
      case "component.create":
        // 已在 apply 前展开；走到这里说明调用方绕过了展开
        throw new Error("component.create 必须先展开");
      case "node.reparent": {
        const { nodeId, parentId } = cmd.params;
        const node = this.state.nodes[nodeId];
        if (!node) {
          if (!pending.has(nodeId)) throw new Error(`节点 ${nodeId} 不存在`);
          break; // 同一批里刚创建，交给执行期
        }
        if (node.type === "page") throw new Error("页面不能重定父级");
        if (parentId === null) {
          // 提到/移回文档根：只允许主组件与组件集合；
          // 已在根上的主组件可以借此按 index 调整绘制顺序
          const targetType = pendingTypes.get(nodeId) ?? node.type;
          if (!isRootNodeType(targetType) || targetType === "page") {
            throw new Error("文档根节点只放页面与主组件或组件集合");
          }
          if (node.parentId) {
            const oldParent = this.state.nodes[node.parentId];
            if (oldParent?.type === "componentSet") throw new Error("变体不能移出组件集合");
          }
          break;
        }
        if (node.type === "component") {
          const parentType = this.state.nodes[parentId]?.type ?? pendingTypes.get(parentId);
          if (parentType !== "componentSet") {
            throw new Error("主组件固定在文档根节点（或组件集合里），不能移进其它节点");
          }
          const oldParent = node.parentId ? this.state.nodes[node.parentId] : null;
          if (oldParent?.type === "componentSet" && oldParent.id !== parentId) {
            throw new Error("变体不能移到别的组件集合");
          }
          // 已存在的集合：只有 variantMap 里登记过的组件才能从这个入口进来
          // （combine 时集合在同批新建，state 里还没有，由变体命令自己负责映射）
          const targetSet = this.state.nodes[parentId];
          if (targetSet?.type === "componentSet" && !Object.values(targetSet.variantMap ?? {}).includes(nodeId)) {
            throw new Error("组件只能通过「复制为新变体」加入集合");
          }
          break;
        }
        if (node.type === "componentSet") throw new Error("组件集合固定在文档根节点");
        if ((this.state.nodes[parentId]?.type ?? pendingTypes.get(parentId)) === "componentSet") {
          throw new Error("组件集合只能包含主组件；请用「复制为新变体」加入");
        }
        if (!node.parentId || !this.state.nodes[node.parentId]) throw new Error("根节点不能重定父级");
        const parent = this.state.nodes[parentId];
        if (!parent) {
          if (!pending.has(parentId)) throw new Error(`父节点 ${parentId} 不存在`);
          break; // 同一批里刚创建，交给执行期
        }
        let cur: DocNode | undefined = parent;
        while (cur) {
          if (cur.id === nodeId) throw new Error("不能把节点移到自己的后代里");
          cur = cur.parentId ? this.state.nodes[cur.parentId] : undefined;
        }
        break;
      }
      case "instance.create": {
        const { componentId, parentId, nodeId } = cmd.params;
        const master = this.state.nodes[componentId];
        if (!master || master.type !== "component") throw new Error(`组件 ${componentId} 不存在`);
        if (!this.state.nodes[parentId]) throw new Error(`父节点 ${parentId} 不存在`);
        if (wouldCreateComponentCycle(this.state, componentId, parentId)) {
          throw new Error("组件不能直接或间接包含自身");
        }
        // 派生 id 必须可用：重复物化不能覆盖已有节点
        for (const n of materializeInstance(this.state, componentId, nodeId, parentId, 0, 0)) {
          if (this.state.nodes[n.id]) throw new Error(`实例节点 id ${n.id} 已存在`);
        }
        break;
      }
      case "pageGroup.create":
      case "pageGroup.update":
      case "pageGroup.delete":
      case "pageGroup.reorder": {
        validatePageGroupCommand(this.state, cmd);
        break;
      }
      default:
        break;
    }
  }

  /** 应用一条或一批命令（原子）；自动记录逆命令供撤销。 */
  apply(cmds: Command | Command[], label = "edit"): void {
    const list = this.expand(Array.isArray(cmds) ? cmds : [cmds]);
    this.validateLocks(list);
    const affected = new Set<NodeId>();
    for (const cmd of list) this.collectAffected(cmd, affected);
    const pending = new Set<NodeId>();
    // 同一批里"先 reparent 到根、再改成 component"是转组件的固定写法：
    // 校验看批处理后的类型，而不是当前类型
    const pendingTypes = new Map<NodeId, DocNode["type"]>();
    for (const cmd of list) {
      if (cmd.type === "node.create") for (const n of cmd.params.nodes) pendingTypes.set(n.id, n.type);
      else if (cmd.type === "node.update" && cmd.params.patch.type) pendingTypes.set(cmd.params.nodeId, cmd.params.patch.type);
    }
    // 同一批里被删除的页面：展开阶段只清理"删除前已存在"的入站链接，
    // 之后再往同批里加的链接必须在这里拦下（否则 applyOne 在删完页面后才抛错，留下半截状态）
    const deletedPages = new Set<NodeId>();
    for (const cmd of list) {
      if (cmd.type !== "node.delete") continue;
      if (this.state.nodes[cmd.params.nodeId]?.type === "page") deletedPages.add(cmd.params.nodeId);
    }
    for (const cmd of list) {
      this.validateOne(cmd, pending, pendingTypes, deletedPages);
      if (cmd.type === "node.create") for (const n of cmd.params.nodes) pending.add(n.id);
    }
    const inverses: Inverse[] = [];
    const changed = new Set<NodeId>();
    const cleanup = this.collectPropertyCleanup(list);
    for (const cmd of list) {
      inverses.unshift(this.applyOne(cmd, changed));
    }
    this.cleanupDeletedProperties(cleanup, affected, changed, inverses);
    this.recordOverrides(list, affected, changed, inverses);
    this.syncComponents(affected, changed, inverses);
    this.runLayoutPass(changed, inverses);
    if (inverses.length > 0) {
      if (this.transaction) {
        // 逆操作按"后发生的在前"合并，撤销时才能正确倒放
        this.transaction.inverses = [...inverses, ...this.transaction.inverses];
      } else {
        this.undoStack.push({ label, inverses, revision: ++this.revisionSeq });
        this.redoStack = [];
      }
      this.state.version += 1;
      this.emit(changed);
    }
  }

  /**
   * 事务：把一段同步/异步执行中的多条命令合并成**一条**撤销记录。
   *
   * - 内层事务不新建记录，并入最外层（内层抛错会继续向上抛，回滚由最外层负责）；
   * - 抛错时把已执行的命令按逆序回滚，文档回到进入事务前的状态，撤销栈不留记录；
   * - 命令的确定性约束不变：事务内仍然禁止 `Date.now`／随机／IO。
   *
   * **只允许一个事务在飞**：合并语义是针对嵌套设计的，区分不了"嵌套"与"并发"。
   * 并发进入的事务会被并进第一个事务（撤销/回滚会连带影响另一个调用），
   * 所以宿主（MCP 执行器）必须保证调用串行——见 `apps/desktop/src/main/mcp/queue.ts`。
   */
  async transact<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
    if (this.transaction) return fn();

    const mine: { label: string; inverses: Inverse[] } = { label, inverses: [] };
    this.transaction = mine;
    try {
      const result = await fn();
      // 可能已被 `abortTransact()` 中止：那样就不再落撤销记录
      if (this.transaction === mine) {
        this.transaction = null;
        if (mine.inverses.length > 0) {
          this.undoStack.push({ label, inverses: mine.inverses, revision: ++this.revisionSeq });
          this.redoStack = [];
          // 提交发生在最后一次 emit 之后：再通知一次，让"脏标记 / 窗口标题"这类订阅者看到新状态。
          // 少了这一下，MCP 改完文档主进程仍以为它是干净的（⌘Q 会静默丢稿）。
          this.emit(new Set<NodeId>());
        }
      }
      return result;
    } catch (error) {
      if (this.transaction === mine) {
        this.transaction = null;
        this.rollback(mine.inverses);
      }
      throw error;
    }
  }

  /**
   * 中止进行中的事务：把已执行的命令倒放回事务开始前，且**不留撤销记录**。
   * 用于"拖到一半按 Esc"——手势取消不该在撤销栈里留下一条净效果为空的记录。
   */
  abortTransact(): void {
    const tx = this.transaction;
    if (!tx) return;
    this.transaction = null;
    this.rollback(tx.inverses);
  }

  /** 事务失败时倒放已执行的命令；不产生撤销记录。 */
  private rollback(inverses: Inverse[]): void {
    if (inverses.length === 0) return;
    const changed = new Set<NodeId>();
    for (const inv of inverses) this.applyOne(inv.cmd, changed, inv.snapshot);
    this.state.version += 1;
    this.emit(changed);
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    const changed = new Set<NodeId>();
    const forward: Inverse[] = [];
    for (const inv of entry.inverses) {
      forward.unshift(this.applyOne(inv.cmd, changed, inv.snapshot));
    }
    this.redoStack.push({ label: entry.label, inverses: forward, revision: entry.revision });
    this.state.version += 1;
    this.emit(changed);
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    const changed = new Set<NodeId>();
    const back: Inverse[] = [];
    for (const inv of entry.inverses) {
      back.unshift(this.applyOne(inv.cmd, changed, inv.snapshot));
    }
    this.undoStack.push({ label: entry.label, inverses: back, revision: entry.revision });
    this.state.version += 1;
    this.emit(changed);
    return true;
  }

  /**
   * 当前文档自上次落盘以来是否有改动。
   * 以"保存点"为准：分支号与撤销/重做栈深度都回到保存时的值才算干净，
   * 因此"改一下 → 撤销 → 重做"会正确回到干净状态。
   */
  get isDirty(): boolean {
    return this.currentRevision() !== this.savedRevision;
  }

  /** 当前内容对应的修订号（撤销到某条记录时回到它的修订号，因此"撤销→重做"会重新变干净）。 */
  private currentRevision(): number {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].revision : 0;
  }

  /** 标记"当前状态已落盘"；打开文件后也用它把基线对齐。 */
  markSaved(): void {
    this.savedRevision = this.currentRevision();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** 下一条将被撤销的记录名（调试与"agent 改了什么"的提示用）。 */
  get undoLabel(): string | null {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].label : null;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private applyOne(cmd: Command, changed: Set<NodeId>, snapshot?: DocNode[]): Inverse {
    switch (cmd.type) {
      case "node.create": {
        const { nodes, parentId, index } = cmd.params;
        const storedNodes: DocNode[] = [];
        for (const n of nodes) {
          // 归一化写在副本上：命令参数属于调用方，apply 不应改写它
          const stored: DocNode = { ...n };
          if (stored.vector) {
            // 路径的锚点允许以父容器坐标传入：平移归一化后由包围盒推导节点框
            validateVector(stored.vector);
            const norm = normalizeVector(stored.vector.contours, stored.vector.fillRule);
            stored.vector = norm.vector;
            stored.x += norm.bounds.x;
            stored.y += norm.bounds.y;
            stored.width = Math.max(1, norm.bounds.width);
            stored.height = Math.max(1, norm.bounds.height);
          }
          if (stored.type === "polygon") {
            // 边数是多边形唯一的形状参数：任何入口（GUI / AI）都给同一套夹紧
            stored.sides = clampSides(stored.sides);
            stored.width = Math.max(1, stored.width);
            stored.height = Math.max(1, stored.height);
          }
          if (stored.interactions !== undefined) {
            // 与 polygon 同理：入口统一归一化，写进文档的都是合法值
            stored.interactions = normalizeInteractions(this.state, stored.id, stored.interactions);
          }
          storedNodes.push(stored);
          this.state.nodes[stored.id] = stored;
        }
        const parent = parentId ? this.state.nodes[parentId] : null;
        const rootId = storedNodes[0].id;
        if (parent) {
          const at = index ?? parent.children.length;
          parent.children.splice(at, 0, rootId);
          storedNodes[0].parentId = parent.id;
          changed.add(parent.id);
        } else {
          this.state.rootIds.push(rootId);
        }
        for (const n of storedNodes) changed.add(n.id);
        return { cmd: { type: "node.delete", params: { nodeId: rootId } } };
      }
      case "node.delete": {
        const { nodeId } = cmd.params;
        const removed: DocNode[] = [];
        walkSubtree(this.state, nodeId, (n) => removed.push({ ...n, children: [...n.children] }));
        const node = this.state.nodes[nodeId];
        if (!node) return { cmd: { type: "node.update", params: { nodeId, patch: {} } } };
        const parentId = node.parentId;
        const parent = parentId ? this.state.nodes[parentId] : null;
        const index = parent ? parent.children.indexOf(nodeId) : this.state.rootIds.indexOf(nodeId);
        if (parent) parent.children.splice(parent.children.indexOf(nodeId), 1);
        else this.state.rootIds.splice(this.state.rootIds.indexOf(nodeId), 1);
        if (parent) changed.add(parent.id);
        for (const n of removed) {
          delete this.state.nodes[n.id];
          changed.add(n.id);
        }
        // 逆命令：重建子树（removed 为前序快照，parentId 指向原父）
        const rebuild = removed.map((n, i) => (i === 0 ? { ...n, parentId } : n));
        return { cmd: { type: "node.create", params: { nodes: rebuild, parentId, index } } };
      }
      case "node.update": {
        const { nodeId } = cmd.params;
        const node = this.state.nodes[nodeId];
        if (!node) return { cmd: { type: "node.update", params: { nodeId, patch: {} } } };
        // 路径的两个隐式规则：给 vector 时包围盒即节点框；只改宽高时按比例缩放锚点
        const next: Partial<DocNode> = { ...cmd.params.patch };
        if (next.vector) {
          validateVector(next.vector as VectorPath);
          const norm = normalizeVector(next.vector.contours, next.vector.fillRule);
          next.vector = norm.vector;
          next.x = (next.x ?? node.x) + norm.bounds.x;
          next.y = (next.y ?? node.y) + norm.bounds.y;
          next.width = Math.max(1, norm.bounds.width);
          next.height = Math.max(1, norm.bounds.height);
        } else if (node.vector && !("vector" in next) && (next.width !== undefined || next.height !== undefined)) {
          const sx = next.width !== undefined ? (next.width as number) / Math.max(1, node.width) : 1;
          const sy = next.height !== undefined ? (next.height as number) / Math.max(1, node.height) : 1;
          const scaled = scaleVector(node.vector, sx, sy);
          const bounds = vectorBounds(scaled);
          next.vector = scaled;
          // 扁平路径在垂直于自身的方向上没有跨度：以包围盒为准，保证节点框与几何一致
          next.width = Math.max(1, bounds.width);
          next.height = Math.max(1, bounds.height);
        }
        // 多边形：边数任何入口都夹紧到 3–12；宽高下限与其它节点一致
        if (node.type === "polygon") {
          if (next.sides !== undefined) next.sides = clampSides(next.sides as number);
          if (next.width !== undefined) next.width = Math.max(1, next.width as number);
          if (next.height !== undefined) next.height = Math.max(1, next.height as number);
        }
        if (next.interactions !== undefined) {
          next.interactions = normalizeInteractions(this.state, nodeId, next.interactions);
        }
        const prev: Record<string, unknown> = {};
        for (const key of Object.keys(next) as Array<keyof DocNode>) {
          if (key === "style") {
            prev[key] = { ...node.style };
            node.style = { ...(next.style as object) };
          } else {
            prev[key] = node[key];
            (node as unknown as Record<string, unknown>)[key] = next[key];
          }
        }
        changed.add(nodeId);
        return {
          cmd: { type: "node.update", params: { nodeId, patch: prev as Partial<DocNode> } },
        };
      }
      case "component.create":
        throw new Error("component.create 必须先展开");
      case "node.duplicate":
        throw new Error("node.duplicate 必须先展开");
      case "node.reorder":
        throw new Error("node.reorder 必须先展开");
      case "node.align":
      case "node.distribute":
      case "node.group":
      case "node.ungroup":
      case "node.scale":
      case "node.rotate":
        throw new Error("排列/分组/缩放命令必须先展开");
      case "boolean.union":
      case "boolean.subtract":
      case "boolean.intersect":
      case "boolean.exclude":
        throw new Error("布尔命令必须先展开");
      case "node.convertToPath":
        throw new Error("转路径命令必须先展开");
      case "instance.resetOverride":
        throw new Error("instance.resetOverride 必须先展开");
      case "slot.create":
      case "slot.fill":
      case "slot.clear":
        throw new Error("插槽命令必须先展开");
      case "property.define":
      case "property.rename":
      case "property.delete":
      case "property.set":
        throw new Error("属性命令必须先展开");
      case "instance.swap":
      case "component.detach":
        throw new Error("实例生命周期命令必须先展开");
      case "variant.combine":
      case "variant.add":
      case "variant.set":
      case "variant.updateProperty":
      case "variant.remove":
      case "variant.removeValue":
        throw new Error("变体命令必须先展开");
      case "node.reparent": {
        const { nodeId, parentId, index, x, y } = cmd.params;
        const node = this.state.nodes[nodeId];
        if (!node) throw new Error(`节点 ${nodeId} 不存在`);
        const oldParent = node.parentId ? this.state.nodes[node.parentId] : null;
        if (node.parentId && !oldParent) throw new Error(`节点 ${nodeId} 的父级不存在`);
        const oldIndex = oldParent ? oldParent.children.indexOf(nodeId) : this.state.rootIds.indexOf(nodeId);
        if (oldIndex < 0) throw new Error(`节点 ${nodeId} 的父子关系不一致`);
        const oldX = node.x;
        const oldY = node.y;
        const parent = parentId ? this.state.nodes[parentId] : null;
        if (parentId !== null && !parent) throw new Error(`父节点 ${parentId} 不存在`);
        if (oldParent) oldParent.children.splice(oldIndex, 1);
        else this.state.rootIds.splice(oldIndex, 1);
        if (parent) {
          const at = index ?? parent.children.length;
          parent.children.splice(at, 0, nodeId);
          node.parentId = parentId;
        } else {
          // 提到文档根：主组件不挂在任何页面下；index 指根列表里的位置
          const at = index === undefined ? this.state.rootIds.length : Math.max(0, Math.min(index, this.state.rootIds.length));
          this.state.rootIds.splice(at, 0, nodeId);
          node.parentId = null;
        }
        if (x !== undefined) node.x = x;
        if (y !== undefined) node.y = y;
        changed.add(nodeId);
        if (oldParent) changed.add(oldParent.id);
        if (parent) changed.add(parent.id);
        return {
          cmd: {
            type: "node.reparent",
            params: {
              nodeId,
              parentId: oldParent ? oldParent.id : null,
              index: oldIndex,
              x: oldX,
              y: oldY,
            },
          },
        };
      }
      case "instance.create": {
        const { componentId, parentId, nodeId, x, y, name } = cmd.params;
        const nodes = materializeInstance(this.state, componentId, nodeId, parentId, x, y, name);
        const parent = this.state.nodes[parentId];
        if (!parent) throw new Error(`父节点 ${parentId} 不存在`);
        for (const n of nodes) this.state.nodes[n.id] = n;
        parent.children.push(nodes[0].id);
        for (const n of nodes) changed.add(n.id);
        return { cmd: { type: "node.delete", params: { nodeId: nodes[0].id } } };
      }
      case "token.define":
      case "token.delete":
      case "token.rename":
        return applyTokenCommand(this.state, cmd, changed);
      case "pageGroup.create":
      case "pageGroup.update":
      case "pageGroup.delete":
      case "pageGroup.reorder":
        return applyPageGroupCommand(this.state, cmd, changed);
      case "pageGroup.assignPages":
        throw new Error("pageGroup.assignPages 应在展开阶段消解");
      case "doc.setStrictTokens": {
        const prev = this.state.strictTokens === true;
        this.state.strictTokens = cmd.params.value;
        // 与 token.* 同一口径：文档级改动标 __doc__，UI 才知道要重绘
        changed.add("__doc__" as NodeId);
        return { cmd: { type: "doc.setStrictTokens", params: { value: prev } } };
      }
      case "doc.setDefaultTheme": {
        // 命令层也不信任调用方：坏值会让整份文档按"未知模式"解析，宁可整次 apply 回滚
        const value = cmd.params.value;
        if (value !== "light" && value !== "dark") {
          throw new AppError("core.doc.invalidTheme", { value: String(value) });
        }
        const prev = this.state.defaultTheme ?? "light";
        this.state.defaultTheme = value;
        // 文档级改动标 __doc__：画布按它整体重绘（与 token.* / strictTokens 同一口径）
        changed.add("__doc__" as NodeId);
        return { cmd: { type: "doc.setDefaultTheme", params: { value: prev } } };
      }
    }
  }

  /** 整体替换文档（打开文件用）。 */
  replace(state: DocState): void {
    this.state = state;
    this.undoStack = [];
    this.redoStack = [];
    this.savedRevision = 0;
    this.emit(new Set());
  }

  /** 派生几何允许写回的字段：只限几何，不允许借道改样式/文本/结构。 */
  private static readonly DERIVED_KEYS = new Set(["x", "y", "width", "height"]);

  /**
   * 派生几何写回（如文本自动高度）：不进撤销栈，仍走同一套 applyOne 与布局 pass。
   * 只允许由宿主在测量完成后调用，且只接受 `node.update` 的几何字段。
   */
  applyDerived(cmds: Command | Command[]): void {
    const list = this.expand(Array.isArray(cmds) ? cmds : [cmds]);
    for (const cmd of list) {
      if (cmd.type !== "node.update") throw new Error("applyDerived 只接受 node.update");
      const keys = Object.keys(cmd.params.patch);
      if (keys.length === 0 || keys.some((key) => !DocStore.DERIVED_KEYS.has(key))) {
        throw new Error("applyDerived 只允许写回 x / y / width / height");
      }
    }
    const changed = new Set<NodeId>();
    for (const cmd of list) this.applyOne(cmd, changed);
    this.runLayoutPass(changed, []);
    if (changed.size > 0) {
      this.state.version += 1;
      this.emit(changed);
    }
  }

  /**
   * 文档快照（保存用）。
   *
   * 用 JSON 深拷贝而不是 `structuredClone`：文档格式本来就只有 JSON 值，
   * 而 `structuredClone` 遇到 Vue reactive 代理 / 函数 / DOM 对象会抛 `DataCloneError`。
   * 只要 UI 层不小心把 `ref(...).value` 或 `reactive(...)` 塞进过一次命令参数，
   * 文档里就会永久留下代理，之后每次保存都会静默失败（这条路径没有 try/catch）。
   */
  snapshot(): DocState {
    return JSON.parse(JSON.stringify(this.state)) as DocState;
  }
}
