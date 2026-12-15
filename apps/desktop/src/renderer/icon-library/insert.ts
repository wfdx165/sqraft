/**
 * 图标的插入与替换（结构：frame 24 + 一个 path 子节点）。
 *
 * 为什么不直接插一条 path：核心规定 `vector` 节点的框恒等于几何包围盒
 * （`packages/core/src/store.ts` 的 node.create / node.update），`minus` 这类图标
 * 会变成 14×2，自动布局和对齐都不稳定。frame 固定住 24 的网格，路径按 Lucide 的
 * viewBox 放进去，和现在拖入 SVG 的结构一致。
 *
 * 颜色默认字面量（可随后在检查器换 Token）；严格 Token 模式与 `import_svg` 一致，
 * 导入内容不受约束。
 */
import { createNode, worldRect, type DocNode, type DocStore, type NodeId } from "@sqraft/core";
import { hitTest, isLocked } from "../canvas/hit";
import type { ImageInsertDeps } from "../canvas/image-actions";
import { localizeError } from "../errors";
import { docStore, hooks, select, switchMode, ui } from "../store";
import { showToast } from "../toast";
import { t } from "../i18n";
import { ensureEditable } from "../edit-guard";
import { iconVector } from "./convert";
import { loadIconCatalog, type IconEntry } from "./catalog";
import { ICON_DEFAULT_COLOR, ICON_NAME_PREFIX, ICON_STROKE } from "./constants";
import { rememberIcon } from "./recents";
import { iconContainerOf, iconPageOf, instanceAncestorOf, placeIcon } from "./target";

export function iconFrameName(entry: IconEntry): string {
  return `${ICON_NAME_PREFIX}${entry.name}`;
}

/** 一个图标 = frame（size×size）+ 一条描边路径；id 在命令创建前生成。 */
export function createIconNodes(
  entry: IconEntry,
  size: number,
  color = ICON_DEFAULT_COLOR,
): [DocNode, DocNode] {
  const frame = createNode("frame", {
    name: iconFrameName(entry),
    width: size,
    height: size,
    // 图标通常不满框（minus 只有一条线），裁剪没有意义，还会吃掉描边
    clip: false,
    style: {},
  });
  const path = createNode("path", {
    name: entry.name,
    parentId: frame.id,
    width: size,
    height: size,
    vector: iconVector(entry, size / 24),
    style: { fill: null, stroke: { value: color }, strokeWidth: ICON_STROKE },
  });
  frame.children = [path.id];
  return [frame, path];
}

/** 在指定父级插入图标；返回 frame id。一个命令 = 一个撤销步。 */
export function applyIconAt(
  store: Pick<DocStore, "doc" | "apply">,
  entry: IconEntry,
  size: number,
  parentId: NodeId,
  x: number,
  y: number,
  color = ICON_DEFAULT_COLOR,
): NodeId {
  const nodes = createIconNodes(entry, size, color);
  nodes[0].parentId = parentId;
  nodes[0].x = x;
  nodes[0].y = y;
  store.apply({ type: "node.create", params: { nodes, parentId } }, "插入图标");
  return nodes[0].id;
}

/** 视口中心命中的页面或活动页。 */
function currentPage(): DocNode | null {
  const pageId = hooks.getActivePageId() ?? ui.activePageId;
  const page = pageId ? docStore.doc.nodes[pageId] : null;
  return page?.type === "page" ? page : null;
}

export interface InsertIconOptions {
  /** 拖拽落点（世界坐标）；省略 = 点击插入 */
  anchor?: { x: number; y: number };
}

/**
 * 面板点击/拖拽插入：有选中容器就进容器，否则落在指针或视口中心。
 * 返回新 frame 的 id；没有可插入的页面时提示并返回 null。
 */
export function insertIconFromPanel(
  entry: IconEntry,
  size: number,
  options: InsertIconOptions = {},
): NodeId | null {
  if (!ensureEditable()) return null;
  const initialPage = currentPage();
  if (!initialPage) {
    showToast(t("icons.noPage"), "error");
    return null;
  }
  switchMode("edit");

  let page = initialPage;
  let container: DocNode | null = null;
  let anchorLocal: { x: number; y: number } | null = null;

  if (options.anchor) {
    const vp = hooks.getViewport();
    const hit = vp ? hitTest({ ...vp, dpr: window.devicePixelRatio }, options.anchor.x, options.anchor.y) : null;
    const hitPage = hit ? docStore.doc.nodes[hit.pageId] : null;
    // 拖到非活动页：落到松手处所在的页面（与插入图片一致），而不是夹回活动页
    if (hitPage?.type === "page") page = hitPage;
    container = iconContainerOf(docStore.doc, hit?.id ?? null);
    if (container && iconPageOf(docStore.doc, container)?.id !== page.id) container = null;
    const origin = container ? worldRect(docStore.doc, container.id) : worldRect(docStore.doc, page.id);
    if (origin) anchorLocal = { x: options.anchor.x - origin.x, y: options.anchor.y - origin.y };
  } else if (ui.selection.length === 1) {
    container = iconContainerOf(docStore.doc, ui.selection[0] ?? null);
  }

  // 实例内部没有可新增的母版节点：插入一律拒绝，改母版或用插槽
  if (container && instanceAncestorOf(docStore.doc, container.id)) {
    showToast(t("icons.instanceInterior"), "error");
    return null;
  }

  const parent = container ?? page;
  const { x, y } = placeIcon(parent, size, anchorLocal);
  const frameId = applyIconAt(docStore, entry, size, parent.id, x, y);
  // pan 模式下 getActivePageId 取的是视口中心页；switchMode 不改活动页。
  // 必须和"此刻真正的活动页"比，否则图标插到 B、编辑器还停在 A。
  if (page.id !== ui.activePageId) hooks.focusPage(page.id);
  select([frameId]);
  ui.expandedPageId = page.id;
  return frameId;
}

/** 从面板拖到画布：落点即插入点，拖到容器上就进容器。 */
export async function dropIcon(
  event: DragEvent,
  deps: ImageInsertDeps,
  canvas: HTMLCanvasElement | null,
  size: number,
): Promise<boolean> {
  const name = event.dataTransfer?.getData("application/x-sqraft-icon");
  if (!name) return false;
  event.preventDefault();
  if (!ensureEditable()) return true;
  const catalog = await loadIconCatalog();
  const entry = catalog.icons.find((icon) => icon.name === name);
  if (!entry) return true;
  const rect = canvas?.getBoundingClientRect();
  const anchor = rect ? deps.screenToWorld(event.clientX - rect.left, event.clientY - rect.top) : undefined;
  try {
    if (insertIconFromPanel(entry, size, { anchor })) rememberIcon(entry.name);
  } catch (error) {
    showToast(localizeError(error), "error");
  }
  return true;
}

/**
 * 选中项对应的图标 frame：选中的是 frame 本身或它的 path 子节点都认。
 * 名字不以 `icon/` 开头就当普通图层，不参与替换。
 */
export function iconFrameIn(doc: DocStore["doc"], nodeId: NodeId): DocNode | null {
  const node = doc.nodes[nodeId];
  if (!node) return null;
  const frame = node.type === "frame" ? node : node.parentId ? doc.nodes[node.parentId] : null;
  if (!frame || frame.type !== "frame" || !frame.name.startsWith(ICON_NAME_PREFIX)) return null;
  const child = frame.children.length === 1 ? doc.nodes[frame.children[0]] : null;
  return child?.type === "path" ? frame : null;
}

export function iconFrameFor(nodeId: NodeId): DocNode | null {
  return iconFrameIn(docStore.doc, nodeId);
}

/** 画布里当前是否选中了一个图标（右键菜单用它决定是否显示「替换图标…」）。 */
export function selectedIconFrame(): DocNode | null {
  if (ui.selection.length !== 1) return null;
  return iconFrameFor(ui.selection[0]!);
}

/**
 * 原地替换图标：只换 path 的几何与名字、frame 的名字，位置、尺寸、颜色不变。
 * frame 尺寸不变，因此新图标按同一个 size/24 倍率换算。
 */
export async function replaceIconIn(
  store: Pick<DocStore, "doc" | "apply" | "transact">,
  frameId: NodeId,
  entry: IconEntry,
): Promise<boolean> {
  const frame = iconFrameIn(store.doc, frameId);
  if (!frame) return false;
  const pathId = frame.children[0];
  if (!pathId || !store.doc.nodes[pathId]) return false;
  // 用户可能把 frame 拖成非正方形：按短边换算，保持图标不变形
  const size = Math.max(1, Math.min(frame.width, frame.height));
  const vector = iconVector(entry, size / 24);
  await store.transact("替换图标", () => {
    store.apply(
      {
        type: "node.update",
        params: { nodeId: pathId, patch: { name: entry.name, vector, x: 0, y: 0 } },
      },
      "替换图标",
    );
    store.apply(
      { type: "node.update", params: { nodeId: frame.id, patch: { name: iconFrameName(entry) } } },
      "替换图标",
    );
  });
  return true;
}

/** UI 入口：替换并保持选中。锁定图标不进入替换流程。 */
export async function replaceIcon(frameId: NodeId, entry: IconEntry): Promise<void> {
  if (isLocked(frameId) || !ensureEditable()) return;
  switchMode("edit");
  if (await replaceIconIn(docStore, frameId, entry)) select([frameId]);
}
