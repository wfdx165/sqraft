# Sqraft 总体架构设计

> 术语以 [GLOSSARY.md](../GLOSSARY.md) 为准。本文描述 v1 的目标架构与各子系统契约。

## 1. 总览

Sqraft 是纯单机桌面应用（Electron 壳 + Vue 3 / Canvas 2D 渲染层），读写本地 `.sqraft` 文件，并把 `packages/ai-tools` 的工具定义作为 MCP Server 暴露给外部 agent；0.1.7 起应用内还提供 BYOK 的内置 Agent（多供应商，主进程调用模型，ADR-0054），与外部 MCP 共用同一套工具、执行器与撤销语义。架构的唯一主轴是：**一切编辑都是命令，一切消费方（GUI、AI、撤销重做、持久化）都走命令层**。

```
┌─────────────────────────────────────────────────────┐
│  apps/desktop（Electron 壳 + Vue 3 渲染层）                             │
│  顶部标签模块 / 工具竖条 / 图层面板 / 检查器 / Home     │
└───────────────┬─────────────────────┬───────────────┘
                │ 用户事件 → 命令        │ 工具调用
┌───────────────▼─────────────┐ ┌─────▼───────────────┐
│  packages/core（领域核心）    │ │  packages/ai-tools   │
│  文档模型 / 命令系统          │◄──┤  工具 schema（唯一真源）│
│  布局求解 / Token / 组件      │ │  MCP 与 GUI 共用       │
└───────────────┬─────────────┘ └─────────────────────┘
                │ 状态变更事件
┌───────────────▼─────────────┐
│  packages/render（渲染）      │
│  RenderBackend 接口          │
│  Canvas2D 实现 / 视口 / 命中   │
└─────────────────────────────┘
```

依赖方向自上而下单向：`desktop → core ← render`，`ai-tools → core` 的类型。`core` 不依赖任何 UI/渲染/浏览器 API（可在 Node 下测试）。

数据流固定为单向：

```
用户手势/AI 工具调用 → Command → DocumentStore.apply() → 变更事件
                                      ├→ 渲染器重绘
                                      ├→ 面板更新（Vue store 订阅）
                                      └→ Op Log 追加（进文件）
```

## 2. 包结构

```
packages/core/src/
├── model/        节点类型、文档结构、树不变量
├── command/      命令定义、应用器、事务、撤销栈
├── layout/       自动布局求解器（纯函数）
├── token/        Token 集合、主题解析、引用解析
└── component/    组件/实例、属性模型、覆盖

packages/render/src/
├── backend.ts    RenderBackend 接口 + 世界↔屏幕坐标
├── canvas2d.ts   Canvas 2D 实现（含效果离屏合成）
└── renderer.ts   文档树遍历与绘制序（命中检测在 apps/desktop/src/renderer/canvas/hit.ts）

packages/ai-tools/src/
├── index.ts      执行器装配：按工具名分派、按 schema 拦未知参数、写工具事务 + 诊断接线
├── tools.ts      工具清单（JSON Schema + 描述，唯一真源）
├── args.ts       参数解析与校验
├── validate-args.ts 未知参数校验（只查 additionalProperties: false 的层级）
├── serialize.ts  read_document / search_nodes 的序列化与作用域工具
├── diagnostics.ts 写工具诊断接线
├── shared.ts     统一 re-export（handlers 用）
└── handlers/     按域拆分：read / view / nodes / components / tokens / pages / document
```

## 3. 文档模型

**扁平存储 + 树不变量**。文档是一张节点表（`Map<NodeId, Node>`），父子关系由 `parentId` / `children` 表达，满足不变量：

- 每个节点有且仅有一个父节点（页面节点除外，其父为文档）；
- 树无环；删除节点递归删除子树。

扁平表让命令（按 id 定位）与序列化（天然 JSON）都简单，也让未来协作（按节点 id 合并）有落点。

页面是 `rootIds` 中的 `page` 节点（`rootIds` 同时装页面与主组件，`getPages` 按类型过滤），携带 `x / y / width / height`（默认 1440×1024），可在无限画布上自由拖动；新建页面自动放到最右侧页面之右（间距 160）。画布同时渲染所有页面，子节点坐标相对父容器（页面或画板），渲染与命中检测按祖先链累加偏移。

**页面分组**：`doc.pageGroups`（`{ id, name, color?, visible?, locked?, defaultPageSize? }` + 页面上的 `groupId`）只是逻辑归组，页面仍在 `rootIds`，分组不改变坐标系、整页缓存与组件区语义。`visible === false` 的分组跳过渲染、命中、标签与原型流向；`locked === true` 是**整组冻结**——组内页面与子节点不可编辑，`pageGroup.assignPages` 既拒绝移入也拒绝移出，`pageGroup.delete` 两种模式都要先解锁，报错一律指向分组而不是某个页面；`deletePages` 不允许把文档删到一个页面都不剩。这些规则都在命令层（`validatePageGroupCommand`）落地，GUI 与 MCP 走同一条路径。

节点公共字段：`id / type / name / parentId / children / x / y / width / height / rotation / opacity / visible / locked / clip`。坐标相对父节点内容区左上角，旋转绕自身中心；`clip` 只对画板/组件/实例生效。

自动布局相关字段（子项侧）：`layoutSizingW/H`（fixed / hug / fill）、`layoutMinW/H`、`layoutMaxW/H`、`layoutAbsolute`。文本节点另有 `textAutoResize`（auto-width / auto-height / fixed）、`listType`、`truncate`。

节点类型（v1）：`page / frame / group / rect / ellipse / line / polygon / star / path / text / image / instance / component / componentSet / slot`。根节点只放页面、主组件与组件集合（ADR-0025 / ADR-0038）。

**参数化多边形**：`polygon` 节点持有可选的 `sides`（3–12，默认 3），顶点由包围盒推导——包围盒就是形状的外接矩形，改宽高或改边数时顶点重算。三角形只是 `sides: 3` 的实例，不存在独立的 `triangle` 类型。命令层在任何入口夹紧边数，GUI 与 AI 共用同一规则。详见 ADR-0013。

**矢量路径**：`path` 节点持有可选的 `vector` 字段（`{ contours, fillRule }`）。每条轮廓有自己的 `closed` 与锚点，锚点是节点本地坐标，`in/out` 是相对锚点的柄偏移（全 0 = 尖角）；节点框是**曲线的紧包围盒**（按贝塞尔极值算，控制柄不参与，形状与选中框贴合），`fillRule` 为 `nonzero` / `evenodd`。命令层收到 `vector` 时会把整条路径归一化到最小坐标 0，并把平移量计入节点 `x / y`，因此 GUI 与 AI 都可以直接给父容器坐标。布尔运算的结果统一是 `evenodd` 多轮廓 `path`（ADR-0040）。详见 ADR-0012。

**组件、实例与插槽**：`component` 是文档根节点上的主组件（不属于任何页面，见 ADR-0025），持有 `propertyDefs`（文本、布尔、实例替换三种组件属性）；`componentSet` 也是根节点，只装 `component` 子节点，持有 `variantProperties`（枚举属性）与 `variantMap`（组合键 → 变体组件 id），子节点用 wrap 自动布局排布（ADR-0038）；`instance` 是物化子树，持有 `componentId / mainId / propValues / overrides`，子孙节点都是真实节点并带 `mainId` 指回母版；`slot` 是具名内容区域，实例侧用 `slotFilled` 标记默认内容是否已被替换。实例子孙 id 由「实例 id + 母版节点身份键」确定性派生，保证同步、撤销与 AI 读写一致。详见 ADR-0014 与 §7。

## 4. 命令系统

命令是一条 JSON 记录：`{ type, params }`。核心约束：

1. **确定性**：同一文档状态 + 同一命令 = 唯一结果。禁止命令内读时间、随机数、外部资源（资源先注册、后引用）。
2. **可逆**：每条命令实现 `invert(doc)`，得到逆命令入撤销栈。
3. **原子**：一批命令先整批校验（`vector` 合法性等）再执行——要么全成、要么全不成；中途抛错不留「已生效但无法撤销」的改动。
4. **可合并**：连续手势（拖拽、调间距）走事务——`begin / update(重放) / commit`，提交时合并为一条命令写入 Op Log。
5. **命令展开**：`component.create`、`instance.create`、`instance.swap`、`component.detach`、`slot.*`、`property.*`、`variant.*`、`instance.resetOverride` 在 `apply` 前展开成基础节点命令；母版同步与自动覆盖记录作为同一批命令追加。批命令校验时会把「同一批里先创建、后引用」的节点视为已存在。所有逆命令进同一个撤销条目。

撤销栈存逆命令流；每 N 条命令做一次**检查点快照**（内存），用于快速回退与崩溃恢复。文件持久化为"快照 + 增量操作日志"（见 §10）。

AI 工具最终也落到这套命令上：**GUI 和 Agent 是同一命令层的两个前端**，这是本架构最重要的不变式。

## 5. 渲染管线

`RenderBackend` 是核心与渲染之间的唯一接口：

```ts
interface RenderBackend {
  beginFrame(viewport: Viewport): void;
  /** 压入容器位移与绕中心的旋转，子节点相对容器绘制 */
  pushTransform(x: number, y: number, rotation?: number, width?: number, height?: number): void;
  popTransform(): void;
  /** 压入圆角矩形裁剪区（当前坐标系） */
  pushClip(x: number, y: number, width: number, height: number, radius: CornerRadius): void;
  popClip(): void;
  pushOpacity(alpha: number): void;
  popOpacity(): void;
  drawRect(node: DocNode, fill?: string, stroke?: string, strokeWidth?: number, radius?: CornerRadius, shadow?: boolean): void;
  drawEllipse(node: DocNode, fill?: string, stroke?: string, strokeWidth?: number): void;
  drawPath(node: DocNode, vector: VectorPath, fill?: string, stroke?: string, strokeWidth?: number): void;
  drawPolygon(node: DocNode, points: readonly Point[], fill?: string, stroke?: string, strokeWidth?: number): void;
  drawText(node: DocNode, fill?: string, stroke?: string): void;
  endFrame(): void;
}
```

- 绘制序 = 文档树深度优先（子在父上层），与图层面板顺序一致；
- 矢量路径由 `drawPath` 绘制：无手柄的段退化为直线，有手柄的段用三次贝塞尔；描边端点/拐角取圆角，多轮廓按节点 `fillRule` 填充（`nonzero` / `evenodd`）；
- 参数化多边形由 `drawPolygon` 绘制：顶点由 `polygonPoints(sides, width, height)` 在每帧推导（顶点朝上、撑满包围盒），同样支持旋转与填充/描边；
- 画板与矩形/组件共用同一套样式规则：有填充才画底色，无填充就是透明容器；画板不再强制白底、默认边框或投影。画板工具新建画板时默认填 `color/surface`，保持既有视觉；
- 插槽与画板/矩形共用样式绘制；空插槽占位与拖入高亮是 UI 叠加层，不进入文档渲染、导出或 AI 截图；
- **节点效果**（见 ADR-0018）：`style.effects` 是有序列表，投影 / 内阴影 / 图层模糊 / 背景模糊共用一条管道 —— 带可见效果的节点先把自绘与整棵子树画进离屏，按 pad（`blur + |offset| + |spread|`）外扩，再逐条施加效果，裁剪回节点形状，最后合成回当前层。半径是文档单位（随缩放），离屏长边封顶 2048 设备像素、超出按比例降采样；效果不改变包围盒，不影响命中与布局。父容器 `clip` 会裁掉子节点的效果；内阴影与两种模糊受节点自身圆角裁剪，投影不受；
- **背景模糊**取样“该节点之下、文档层已经画好的内容”，因此画布拆成**三块**：网格层（下）→ 文档层（中，渲染后端独占）→ UI 叠加层（上，指针事件与坐标换算也在这里）。网格因此不会被糊进毛玻璃，UI 叠加层也始终清晰；
- **不透明度是组隔离**：`opacity < 1` 的节点先合成子树再整体乘一次 alpha（逐绘制操作乘 alpha 的做法已废弃，它会让半透明容器内重叠处偏深）；离屏尺寸取「子树包围盒 ∩ 视口」，因此再大的画板在屏幕上也只有一屏大小的离屏，且不透明度层不降采样（降采样会糊文字）；
- 所有页面同屏渲染（无限画布）：页面是白底画板（带柔和投影与悬浮名称标签），子节点经 `pushTransform/popTransform` 应用容器偏移；
- **DPR 感知**：画布物理像素 = CSS 像素 × devicePixelRatio，视口变换矩阵统一处理平移缩放；
- 重绘策略：**全视口重绘**（画布只在脏标记置位时重绘）+ **根节点级视口剔除**（ADR-0032）：页面 / 主组件整棵子树的保守包围盒与视口不相交就跳过，淡化页面的不透明度层按该页包围盒开；包围盒缓存由画布持有、按文档版本失效。效果层、蒙版层与整页（页面 / 根级主组件）的绘制结果跨帧缓存（ADR-0033，按 `id @ epoch` 与变换签名命中，预览 / 编辑中的节点及祖先、背景模糊不缓存；缩放手势中拉伸旧缓存，停下后分帧补清晰）；屏幕上不到半个像素的叶子跳过；图片按屏幕所需分辨率分级解码；只有一次绘制的半透明叶子直接乘 alpha。子树内剔除与脏矩形仍是撞墙后的升级项；
- 渲染器**无状态于文档**：每帧从 DocumentStore 拉取当前状态，杜绝渲染层缓存陈旧数据。

### 5.1 画布交互约定（UI 层，非文档状态）

**两种模式**（`ui.mode`，见 ADR-0010）：

- **拖动模式**：拖动页面之外的空白画布 = 平移；在页面上（含名称标签）拖动**不做任何事**，页面不会被移动；滚轮平移；**单击页面（位移 ≤ 3px）= 切活动页并适配该页**，双击不改选区、不进编辑；按住拖动仍然是平移；进入时清空选区，检查器显示浏览占位；光标抓手/攥拳。
- **编辑模式**：只编辑活动页（`ui.activePageId`）；非活动页以 35% 不透明度淡化且不参与命中；**图层**可直接拖动；**页面与母版只能拖名称标签移动**（页面空白处拖动不做任何事，避免误触整页位移；母版子节点常铺满矩形，标签是唯一入口），缩放仍可拖手柄；视图不能拖拽平移，但滚轮可以滚动（无边界）；缩放锚点固定为活动页中心。
- 切进编辑模式**只在必要时适配**：活动页可见面积 < 15% 才 `fit`，否则保持当前视图不动。
- 滚轮语义两种模式一致：普通滚轮 = 垂直平移（`deltaY / zoom`，`deltaMode` 行/页折算）；`⇧+滚轮` = 横向平移；`⌘/Ctrl + 滚轮` = 以**光标**为锚连续缩放（`exp(-deltaY × 0.0025)`）。按钮、缩放条、预设百分比仍按 1.2 倍一档，并锚活动页中心。
- 缩放条提供两个适配入口：「适配」（编辑模式 = 活动页，拖动模式 = 全部，`⇧1`）与「查看全部」（任何时候都适配所有根节点——页面 + 组件区，不切模式、不改选区与活动页，`⇧2`）。
- 活动页唯一：点击其它页面先切换再执行操作（含落笔绘图、左栏点其它页图层）；左栏页面行与画布共用同一活动页，切回编辑沿用上次活动页。
- **切页即适配**：左栏点页面行、画布上点另一页、拖动模式单击页面都走同一条路——切活动页 + 该页铺满视口（padding 80，`pageFitViewport`）；点当前页不重复缩放。左栏行首小三角只控制图层列表的展开/折叠，不动视口。
- `Esc` 分层退出：取消进行中的画布手势（拖动/缩放/绘制，什么都不提交）→ 关缩放菜单 → 取消行内编辑 → 取消改名 → 收尾钢笔草稿（≥2 锚点提交、1 个丢弃）→ 退出锚点编辑（保留选中）→ 清空选区 → 退出到拖动模式。`Esc` 在钢笔草稿期间是"结束并保留"，不是取消整条；撤销整条靠 `⌘Z`。布局（面板开关）不在 `Esc` 链里。

**命中与编辑**：

- 命中先按**活动页子节点的真实几何**判定（形状可以越出页面：路径、多边形、直线露出页面的部分同样可点中），再按页面矩形判定页面本身与切页；`path` / `polygon` / 带 `vector` 的 `line` 都按几何 + 5px 屏幕容差命中（直线不再依赖 1px 高的包围盒）；**无填充且无描边的形状不参与命中**（仍可从图层面板选中）；
- **根节点名称标签**：页面与根级主组件各有一个标签（`canvas/labels.ts`），图标与左栏共用 `renderer/icons.ts` 的路径——页面是画板图标、母版是组件菱形，母版标签用紫色（与实例/母版的选中色同源）。按住标签拖动 = 移动整页 / 整块母版（页面与母版的**唯一**拖动入口：母版子节点常常铺满整个矩形，画布上没有像素能命中母版本体），双击 = 行内改名，右键 = 页面菜单 / 节点菜单；拖动模式下单击页面仍是切页 + 适配，不弹菜单；
- **双击语义**：`text` 节点 → 行内编辑；`path` 节点 → 进入锚点编辑；`polygon` 节点 → 普通选中（参数化形状不做逐点编辑）；其它节点 → 选中并同步检查器；页面空白 → 选中页面；
- **直线**仍是 `line` 节点，但用两点 `vector` 记录端点，保证水平/垂直线不会被最小尺寸夹成斜线；预览与提交方向一致。
- 拖拽移动有 **3px 屏幕阈值**，双击/手抖不会产生位移命令，也不会占撤销记录；
- 选中对象有 **8 个缩放手柄**（页面最小 200×200、其它节点最小 8×8）；`Shift` 等比（角手柄）；文本节点不给手柄（框随文字走，用「字号」控制）；多选只移动、不出手柄；
- 缩放页面/画板时子节点保持原相对位置与尺寸（不缩放、不裁切）；
- 拖动时显示**参考线**：目标为同父兄弟 + 父容器内容区（padding 内框）+ 父容器边界，边/中线对齐（6px 屏幕阈值，随缩放换算）+ 与最近对象的间距标注；拖动页面时父容器为空，候选是其它页面。绘制（只吸指针角）与缩放（只吸被拖动的边）同样参与，`⌥` 临时关闭吸附；参考线是纯 UI 覆盖层，不进文档、不进撤销；
- **拖动换父级**：每帧按指针求落点（最深的画板/组件，否则页面根；页面外不换父级），合法落点画虚线框 + 标签，松手提交 `node.reparent`（可带几何修正，整批 = 一个撤销条目）。根节点（页面、主组件）不换父级、实例子树内部不换父级、组件子节点不出组件、外部节点不拖进组件；不合法时沉默拒绝。落进自动布局容器默认进流（投影索引 + 插入线，兄弟按求解结果让位、hug 容器同步变尺寸，120ms 缓动，不吸附），`⌘` 落成绝对定位（无让位、无插入线）。跨页拖动中不切活动页，松手才切。细节见内部规格「拖动换父级」与「布局插入预览」（`docs/specs/`，不随仓发布）；
- **边缘自动滚屏**：移动拖拽中指针进入视口边缘 40px 起滚，速度按距离平方变速；每帧按同一屏幕坐标重算落点与参考线；
- **库对象的悬停与选中**：实例与主组件用紫色 `#8b5cf6`——悬停画 1px 虚线 `[4,3]`（无手柄、无尺寸徽标），选中画 1.5px 实线 + 同色手柄与徽标；其它图层仍用 indigo `#4f46e5`。悬停框与命中结果一致：没进入实例时高亮整个实例，进入后高亮命中的子节点；`accentOf` 是唯一取色入口（`canvas/selection-overlay.ts`）。
- **悬停子元素边界**：指针停在画板/组件/实例里时，描出其可见一级子元素的灰色虚线边界（容器开裁剪时裁到容器边界）；手势 / 编辑态进行中隐藏（与选中量距同一套 `busy` 门禁），不影响命中与选中（细节见内部规格「悬停子元素边界」，`docs/specs/`，不随仓发布）；
- **选中量距**：选中图层后，标出它与同父兄弟在上/下/左/右各最近一个之间的间距（`gap > 0` 才画，最多 4 条；端点屏幕距离 < 8px 不画，避免数字叠在一起）；只显示整数、不带单位，样式与拖动时的间距标注一致（`canvas/selection-spacing.ts`）。同父多选用选区包围盒参与计算、跨父级多选不画；受编辑模式 + `select` 工具约束，框选 / 拖参考线 / 拖动 / 钢笔 / 裁切 / 行内编辑期间都不画（`showSelectionSpacing` 统一收口），不受「显示参考线」开关影响；
- 检查器顶部显示选中对象的名称与完整 ID（页面同样适用），ID 可一键复制。

**钢笔（`P`）**：

- 点击 = 角点；按下拖拽 = 平滑锚点（镜像手柄、对侧长度保留），`⌥` 断链只动当前侧；双击锚点把两侧手柄归零。
- 点回首锚闭合（至少 3 个锚点，8px 吸附）；`Enter` / 双击空白结束开放路径；`Esc` 结束并保留；草稿期间 `⌘Z` / `Delete` / `Backspace` 删除最后一个锚点，不触碰文档撤销栈。
- `⇧` 把下一段约束到 45°；必须在页面内起笔，后续锚点可越出页面；相邻重合点去重。
- 切工具 / 切模式 / 点画布以外 / 窗口失焦都按 `Esc` 规则收尾；结束时一次性 `node.create`，回到选择工具并选中新路径。
- 双击路径进入**锚点编辑**：隐藏 8 个缩放手柄，显示全部锚点与当前锚点的手柄；拖锚点/手柄改形（联动规则同上），拖本体移动整条；`Esc` 退出并保留选中。一次拖动 = 一条 `node.update`。
- 命中：无填充/开放路径按实际描边距离（5px 屏幕容差）；有填充的闭合路径内部也算命中。
- 默认样式：开放 = `color/text` 2px 描边；闭合 = `color/primary` 填充；检查器可改填充、描边、线宽与闭合状态。

**渲染期预览**：拖动/缩放过程通过 `drawDocument` 的 `movePreview` / `resizePreview` 选项偏移或替换几何（路径缩放同时用 `vectorPreview` 缩放锚点，布局让位用 `geometryPreview` 覆盖子项与容器几何），文档只在 pointerup 时提交：普通拖动是一条 `node.update`，换父级是 `node.reparent` + 几何/尺寸修正的批次（同样一步撤销）。

**三角形（`G`）/ 多边形**：

- 角对角拖出包围盒，拖拽中直接画真实多边形轮廓；`⇧` 在三角形上锁正三角形比例 `1 : √3/2`（以拖动更长的方向为基准）。
- 创建的是 `polygon` 节点（`sides: 3`），默认名「三角形 N」、填充 `color/primary`、无描边；其它边数默认名「多边形 N」。
- 检查器：类型标签按 `sides` 显示「三角形 / 多边形」；「边数」输入夹在 3–12，改边数不改包围盒；不显示圆角。
- 命中：有填充时内部可点；无填充时按描边距离（5px 屏幕容差），与路径同一策略。
- 双击 = 普通选中，不进锚点编辑；顶点不能逐点拖动（参数化形状）。

### 5.2 面板与快捷键（UI 层，非文档状态）

- **顶部模块（`TopBar.vue`，34px，固定）**：Windows 最左是 `≡` 菜单按钮（打开主进程下发、渲染层自绘的完整应用菜单，替代原生菜单栏与旧右侧 `⋯`）；Home 标签 + 文档标签 + `＋`，右端是保存状态胶囊（点击保存）、更新胶囊、面板开关与演示。标签显示脏点与外部改动点，中键关闭、可拖拽排序、溢出横向滚动；`⌘W` 关当前标签（Home 上等于关窗）、`⌘⇧T` 恢复最近关闭、`⌘1..9` 按顺序激活（Home 算第 1 个）。上限 10 个文档标签，超出只弹 toast。文件级动作（新建 / 打开 / 另存为 / 导出）全在应用菜单与 `⌘K`。MCP 连接状态与 agent 清单仍是画布上方的浮动胶囊（带浮层，塞不进 34px）。细节见内部规格「多标签工作台」（`docs/specs/multi-tab.md`）。
- **工具竖条（`ToolRail.vue`）**：40px 浮动玻璃条，贴在左栏右侧 12px，自上而下是拖动 / 编辑模式与八个绘图工具；左栏收起时跟着左移。原来的顶部浮动工具栏胶囊与溢出收纳（`fitBar` / `hiddenGroups`）已移除。
- **左右面板可各自收起，Agent 独立左下角且可自由拖动**：左栏（页面 / 组件 / 设计系统 / 图标）与右侧检查器仍是浮动玻璃卡，边缘 6px 热区拖宽（左 220–480、右 200–420，默认 300 / 276）。宽度存 `localStorage` 的 `sqraft.panels.v1`，展开状态不跨启动。Agent 不在右栏页签内：它是画布区域左下角的独立浮动玻璃卡（`AgentPanel.vue`，默认显示；左栏展开时位于其右侧、左栏收起时贴左边缘），按住头部空白可自由拖到窗口任意位置（可越过顶栏/面板/画布）；顶栏 Agent 按钮 / 视图菜单 / `⌘⌥A`（`view.agent`）切换显隐；默认 360px 宽、工作区高度 60%（380–560px），左上角手柄可调宽高（宽 300–520、高 320–工作区 85%），位置与尺寸存 `sqraft.agent-panel.v1`（`x/y/width/height`，未拖动时 `x/y` 为空用默认左下角锚点）；隐藏时运行继续，顶栏按钮显示运行态点；Agent 完成且结果不可见（切标签 / 面板收起 / 窗口失焦）时弹 toast、顶栏按钮显示完成态绿点（按标签聚合未读，查看对应会话后清除），窗口未聚焦时另经 `main/agent-notify.ts` 发系统桌面通知（点击聚焦窗口、切到对应标签并展开面板；出错也提醒并标明失败，主动 Stop 不提醒）。消息列表只在接近底部（40px）时自动跟随流式输出，向上翻后停止强制滚动并显示悬浮「回到底部」按钮（有新内容时带小点），点击平滑到底并恢复跟随；切换标签 / 新会话仍直接定位到底部。层级 z-index 100，高于画布/面板/顶栏/提示条/设置/命令面板/右键菜单/导出对话框，低于演示模式（900）与快捷键全屏速查（200）；进入演示时自动隐藏 Agent。
- **面板开关**（ADR-0041 经 ADR-0054 修订、内部规格「面板开关」`docs/specs/panel-toggle.md`）：顶栏面板按钮点击弹小菜单——「左侧面板」「右侧面板」（带勾选，只管左栏 / 检查器）与「全部面板」（只管理左栏与检查器：任一侧展开时显示「收起全部」，都收起时显示「展开全部」并恢复收起前状态；Agent 卡片不参与）；快捷键 `⌘⇧[` / `⌘⇧]` / `⌘\`，视图菜单同步三个命令；面板内不做收起按钮与画布边缘把手（Agent 卡片头部收起按钮与顶栏 Agent 开关独立控制 Agent）。窗口级、不按标签记、不跨启动；`Esc` 不管布局，演示也不改动它。Agent 底部操作区是一体化圆角玻璃输入坞（输入、模型胶囊、附件与发送/停止）。
- **左栏 tab**（`页面 | 组件 | 设计系统 | 图标`）与右栏 tab（设计 / 原型）**按标签记忆**，随会话切换还原，不写盘。
- **画布视口按标签记忆**：每标签记 `x / y / zoom`，首次激活走"切页即适配"，之后原样还原。始终只有一块 `CanvasView`，切标签重绑 `docStore` 并恢复视图。
- **图层树**：所有有子元素的容器（画板 / 分组 / 组件 / 实例 / 插槽）都可折叠——单击整行 = 选中 + 切换折叠（`⇧` 多选只选中不切换），行首小三角展开时朝下、折叠时朝右；默认实例折叠、其它容器展开，状态存在 `ui.expandedLayers`（纯 UI，不进文档/撤销/磁盘），折叠不改变选区与画布选中框。
- **页面面板**：页面列表可搜索（忽略大小写子串 + 命中片段高亮 + 「命中 / 总数」徽标），过滤不改变手风琴与展开状态；`⌘F` 从任意位置切到页面 tab 并聚焦搜索框（全局动作，已在框内则全选）。点页面行 = 切页 + 适配该页（再点当前页也会重新适配）；行首小三角单独控制该页图层的展开/折叠。同一个搜索框也过滤**当前展开页**的图层树：输入非空时忽略折叠、列出命中项及其祖先路径，`Enter` 选中第一个、`Esc` 清空；不跨页搜索。
- **数字输入**：检查器的数值框接受四则运算（`+ - * / ( )` 与小数，忽略 `px` / `%` 后缀），`change` 时求值，失败保留原值并抖一下；在字段标签上左右拖动可调值（`⇧` 十倍步长，松手落一条命令）。不支持跨属性引用。
- **`?` 速查**：浮层复用设置里快捷键面板的数据，只列当前上下文可用项（演示 / 文本编辑 / 普通编辑各一套）；`Esc` 或失焦关闭。
- **设计系统面板**：按路径前缀分组列出 `DocState.tokens`（可折叠、可过滤）；颜色行用色块 + 完整路径 + hex（色块点开系统取色器），数字行给数值输入；**改值 / 新增 / 双击改名 / 删除都走命令**（`token.define` / `token.rename` / `token.delete`，可撤销，引用随动）。删除仍被引用的 Token 会先要求确认，确认后把引用冻结成当前取值的字面量，与删除包成同一条撤销——不做"删了就变洋红"的悬空引用；平时不统计引用数，只在这个确认动作里算一次。
- **快捷键注册表**（`apps/desktop/src/renderer/shortcuts.ts`）：动作表 + 默认键位 + `localStorage` 覆盖（只存差异）+ 冲突校验 + 全局分发。tooltip、面板、画布全部从 `keyOf()` 读取，禁止硬编码键位文案（见 ADR-0011）。
- **快捷键面板**是居中对话框（遮罩 + 对话框），点行就地录制；`Esc` / 点遮罩 / `⌘/` 关闭；冲突与浏览器保留键当场拒绝；「恢复默认」需 3 秒内二次确认。
- 单键快捷键在输入框（input / textarea / select / contentEditable）内一律让位；文件类命令（`⌘O / ⌘S`）与页面搜索（`⌘F`）除外。

## 6. 自动布局求解器

纯函数：`solveLayout(spec, children, availW?, availH?) → { items, contentWidth, contentHeight }`。契约：

- 输入：方向、gap、四边 padding、主/交叉轴对齐、`wrap` / `crossGap` / `alignContent`；每个子项的尺寸行为（fixed / hug / fill + min/max）、可见性、绝对定位；
- 输出：子项在容器 border box 内的 `x/y/width/height`，以及容器内容所需尺寸（供 hug 写回）；
- `availW/availH` 为 `undefined` 表示该轴 hug：不分配 fill、不按 space-between 拉伸；
- 算法：**两遍法**——先确定主轴尺寸（fill 只在单行分配剩余空间），再分行/交叉轴排布；
- **wrap 下 fill 退化为 fixed**：换行后没有稳定的剩余空间可分配，避免固定点迭代；
- 隐藏子项退出排布；绝对定位子项原样保留（X/Y 相对容器左上角，忽略 padding）；
- 交叉轴 `stretch` 只作用于 `fixed` / `fill` 子项：`hug` 与文本自动尺寸必须保持内容尺寸，否则会与测量写回形成循环；
- 明确不做：基线对齐、CSS grid、百分比尺寸。

新建 `frame` / `component` 默认带自动布局：纵向、`gap 10`、四边 `padding 10`、尺寸 fixed（`defaultLayoutFor`）。默认只作用于新建入口（工具竖条 / `＋`、AI `create_node`）；历史文档、由既有节点转成的组件、实例物化都不套默认布局。检查器保留“移除布局”，移除后子项保持当前几何。

求解发生在**事务末尾**：从受影响节点向上收集布局容器，自底向上各求解一次，几何写回作为内部 `node.update` 与用户命令共用同一个撤销条目。文档几何是唯一真源，没有 `layoutCache`。

换父级与布局的交界：拖进自动布局容器默认按投影插入（`reorderIndexAt` + 插入线），`⌘` 则保留世界坐标并置 `layoutAbsolute`；同父重排复用同一条 `node.reparent`（同父 + 索引）。离开布局父级时 `fill` 归一成 `fixed`，避免在非布局容器里出现无意义的尺寸行为。插入让位预览直接用同一套 `solveLayout` 求解（剔除移动根、插入等尺寸幽灵子项），渲染层通过 `geometryPreview` 覆盖几何，不改文档。

派生几何（布局求解、文本测量）不写入实例覆盖表；hug 轴与 fill 轴的尺寸也不记录为覆盖。

## 7. 组件系统

- **主组件**是文档根节点上的 `component` 节点（与页面平级，不属于任何页面；详见 ADR-0025），持有 `propertyDefs`（文本、布尔、实例替换三种属性）；组件里只能放实例，不能放组件。画布上先画页面、后画母版，母版永远浮在页面之上；新建母版排到「页面整体包围盒下方 + 间距」的组件区，从左往右一行；缩放到全部时组件区一起取景。绘制哪些根节点由 `rootDrawPlan` 决定：画布渲染画全部，**页面导出只取该页并跳过母版**（母版压在页面上也不会进 PNG）。
- **组件面板**平铺列出全文档母版（不按页面分组）：单击 = 选中母版并飞行定位（不产实例），双击或行尾「+」= 在活动页插入实例（视口中心不落在活动页上时夹回页面内）；左栏页面树只有页面。
- **图标面板**（`IconPanel.vue`，ADR-0051）：内置 Lucide（ISC，2177 个，24×24 线性），目录是仓库里的生成产物、按需加载。搜索匹配英文名 / Lucide 标签 / 约 190 个高频中文别名，另可按 13 个分类浏览与"最近使用"（本机 `localStorage`）。插入结构是 `icon/<name>` 的 frame + 一条描边 path：核心规定 `vector` 节点的框恒等于几何包围盒，frame 负责 24 网格，path 负责图形；点图形选中的是 path（直接改色），点空白选中的是 frame。点击插入到选中容器或视口中心，拖拽落在松手处；尺寸档 16/20/24/32/48（默认 24），描边 2，颜色默认字面量 `#111827`（可换 Token，严格 Token 模式不约束图标插入，与 `import_svg` 一致）。右键图标「替换图标…」原地换几何，位置 / 尺寸 / 颜色不变。
- **实例**是物化子树：实例根带 `componentId / mainId / propValues / overrides`，子孙都是真实节点并带 `mainId`；子孙 id 由「实例 id + 母版节点身份键」确定性派生。实例可跨页引用。
- **同步**：母版结构、样式、尺寸、名称变化后，按组件依赖拓扑序重建所有实例；嵌套组件先于外层；母版与实例同属一个撤销条目。展开是纯函数，不读时间/随机，不在执行期生成新 id。
- **字段级覆盖**：编辑实例内部字段时，命令层按 `mainId` 逐字段比对母版，写入/清除 `NodeOverride`；`style` 可只覆盖子字段。实例根的尺寸与名称可覆盖，位置与可见性属于实例自身；自动布局容器内的几何覆盖不生效。
- **组件属性**：属性优先于覆盖，绑定字段不能再写覆盖；文本/布尔/实例替换分别驱动 `text`、`visible`、嵌套实例的 `componentId`。属性有稳定 id，改名不影响实例值；删除属性或删除目标图层会清理实例值并回落母版。
- **插槽**：母版里的 `slot` 节点具名且组件内唯一，可有默认内容；实例首次填充整体替换默认，清空恢复默认；已填充插槽内容不参与母版同步；删除已填充的母版插槽直接拒绝。
- **替换**：位置不变、尺寸取新组件；同名已填充插槽内容保留；跨组件 `mainId` 交集通常为空，覆盖随之丢弃；形成组件循环的替换被拒绝。
- **脱离**：实例转 `frame`（继承样式/尺寸），插槽转画板（空槽删除），嵌套实例仍为实例；删除主组件时引用它的实例先自动脱离。母版不在页面里，删除页面不牵连母版。
- **未交付**：枚举属性与变体（组件集合）、跨文件组件库、作用域插槽。

## 8. Token 系统

- Token：`{ path: "color/primary" | "spacing/md", type: "color" | "number" | "gradient", values: { light, dark? } }` —— 颜色与渐变带两列取值，`dark` 缺省回退 `light`；数值 Token 只有 `light` 一列（ADR-0042）；
- 节点存**引用**、使用时解析（ADR-0028）：
  - 颜色：`style.fill.token` / `style.stroke.token` / 阴影 `color.token`；
  - 数值：`fontSizeToken`、`lineHeightToken`、`letterSpacingToken`、`paragraphSpacingToken`、`strokeWidthToken`、逐角 `cornerRadiusTokens`、`layout.gapToken` / `crossGapToken` / 逐边 `paddingTokens`。
  - 解析入口是 `packages/core/src/token-resolve.ts`：Token 有效则覆盖字面量，缺失/类型不对回退字面量；渲染、布局求解、文本测量、检查器展示都走同一套。数值 Token 改值会标脏引用节点，布局 pass 重算、文本 reflow 重新测量。
- **改名是原子命令**（`token.rename from → to`）：一次 apply 内搬条目并重写所有节点的颜色引用**与数值引用**（style / layout），**同时改写实例覆盖表**（`instance.overrides[key].style` / `.layout`——它是另一份持久化差异，漏掉的话下一次组件同步会把旧路径写回克隆节点），只占一步撤销；源不存在或目标重名直接抛错，不做静默 no-op；
- **删除**（`token.delete`，MCP 侧是 `delete_token` 的 `detach`）：有引用时先把引用冻结成当前取值的字面量再删（数值引用逐角/逐边只冻结对应项），仍是同一条撤销；实例覆盖由 `recordOverrides` 按克隆节点的新 style 重算，天然自愈；
- **检查器**：颜色走填充/描边下拉；数值字段旁有 Token 按钮（`TokenLink`）打开 `TokenPicker`（只列数值 Token）。统一圆角/内边距的按钮一次绑四角/四边，分角/分边各自独立；手改字面量自动解绑对应槽位。
- **主题**：文档 `defaultTheme`（落盘、可撤销）+ 每标签 `ui.previewTheme`（不落盘、不进撤销栈）+ 页面 / 画板 `node.themeMode`（缺席即继承，就近祖先胜出；组件母版不带，实例跟渲染位置）。上下文在 `drawDocument` 的深度优先遍历里随递归下传，**禁止**逐节点向上找祖先；`themeOf()` 只服务检查器、诊断、`screenshot(format:"text")` 这类一次性查询。导出、缩略图、演示各按本表的「导出跟随什么」取主题（`docs/specs/token-themes.md` §9）；
- **别名**：值可以是 `{ alias: "color/neutral/900" }`，严格同类型、逐模式独立、链深 ≤ 8，成环或超深写入即拒，读取层按断链处理（洋红 + `TOKEN_ALIAS_CYCLE`）。删除仍被别名的 Token 直接拒绝并列出引用者，`token.rename` 在同事务里重写别名目标；
- **体检**：`audit_props`（只读盘点散落值）/ `replace_props`（批量归一，一次撤销步），工具数 40 → 42（`docs/specs/design-audit.md`）；
- **Agent 纪律**：颜色与数值都可以引用 Token，也可以给字面量；两者同时出现时 Token 优先（ADR-0024）。

## 9. 文本与字体

- 整段单一样式：字体族、字重、斜体、字号、行高（auto / px / %）、字距（px / %）、段距（px）、水平对齐（left / center / right / justify）、垂直对齐（top / middle / bottom）、大小写、装饰、列表（无 / 项目符号 / 编号）、fixed 高度截断；富文本 runs 仍在 v1.5。
- 字体族是**受控栈**：Geist / Geist Mono / 系统无衬线 / 系统衬线 / 系统等宽；字重 100–900；不做字体导入与可变字体轴。
- `textAutoResize` 三模式：`auto-width`（不换行）、`auto-height`（固定宽度换行，高度随内容）、`fixed`（宽高固定，可截断）。检查器改 W/H 会切到 fixed。
- 行盒算法在 `packages/core/src/text.ts`（纯函数，宽度测量由调用方注入）：换行、列表缩进、段落间距、截断省略号都由它产出，Canvas 渲染与检查器测量共用同一份结果。
- 测量留在 UI 层：`apps/desktop/src/renderer/text-metrics.ts` 注入 Canvas `measureText`，提交前一次性写回 `text + width/height`；AI 工具通过 `makeExecutor` 的测量参数获得同一能力，无测量的宿主按字号估算。
- 行内编辑使用 **contenteditable** 浮层：与画布共享字体、行高、字距、对齐、装饰与列表 CSS；`⌘Enter` 提交、Esc 取消、失焦提交。编辑期间画布停绘该节点。

## 10. 文件格式

`.sqraft` 是一个 zip 容器：

```
manifest.json      格式版本、生成应用版本
doc.json           最近一次快照
ops.ndjson         快照之后的增量命令流
assets/            图片位图（按内容哈希命名，level: 0 不压缩）
```

- 图片节点两种来源：嵌入图只记 `assetId` 与原图尺寸，字节在 `assets/`（同一张图多处使用只存一份，ADR-0022）；**链接图只记 `sourceUrl`**，字节不进文件、按 URL 缓存在 `userData/image-cache/`（ADR-0027）。链接图的 `naturalWidth/Height` 在首次抓取前为 0，`crop` 缺省表示整图。

- 打开文件 = 载入快照 + 重放增量（确定性命令保证重放安全）；
- 保存时若增量超过阈值则折叠为新快照；
- 读取走快速路径（ADR-0033）：按中央目录取条目，图片（存储条目）是原缓冲区的零拷贝视图，`doc.json` 用原生 `DecompressionStream` 解压（不是 Worker，不受 CSP 限制），认不出的结构退回 `unzipSync`；
- 保存一律**同步压缩**（`zipSync`，`fileio.ts`）：不依赖 Web Worker——打包版 CSP 不放行 `blob:`，fflate 异步 API 用的 blob worker 被拦后回调永不触发（保存曾因此静默挂死）。代价是文档很大时 UI 有可感知停顿：预检上限 1GB 兜住极端体积（超限弹窗并给出降体积建议），预估超 20MB 先 toast 预告再压缩；
- `formatVersion` 单调递增，读取端只向前兼容；**遇到比自己新的格式版本直接拒绝**并提示升级（ADR-0029），迁移走显式迁移函数、只在渲染层执行。

## 11. 存储层

- 文件操作全部在主进程：系统对话框选文件；打开时主进程只登记一次性取件地址 `sqraft-doc://file/<token>`（128 位随机、只能读一次、60 秒过期），渲染层 `fetch` 流式取回字节，不经 IPC 整块克隆（ADR-0033）；`.sqraft` 的序列化/解析仍只在渲染层（主进程不懂格式）。
- **全手动保存**：磁盘文件只在用户按保存时变化，没有自动写回，也没有崩溃恢复快照（明确取舍）。
- 写盘走"同目录临时文件 + rename"的原子替换；保存前比对 mtime，文件被外部改过时提示"覆盖 / 另存为"。
- 关闭窗口/退出时由主进程拦下，向渲染层询问是否有未保存改动；"保存 / 不保存 / 取消"由系统对话框呈现。

## 12. AI 层

**两个消费方：外部 MCP 与内置 Agent**（ADR-0004 经 ADR-0054 修订）。应用把 `packages/ai-tools` 的工具定义挂在 MCP 协议上，外部 agent（Claude Code、Grok Build 等）通过**本机 HTTP** 接入并驱动 Sqraft；0.1.7 起画布左下角可自由拖动、置顶的独立浮动卡片提供应用内对话式 Agent（不占右栏页签，默认显示）：主进程 `src/main/ai/` 自写协议适配（OpenAI-compatible / Anthropic Messages / Gemini generateContent，不引 SDK）经 `main/net/client.ts` 调用官方供应商（OpenCode Go、OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter，固定官方地址）与多个自定义 OpenAI-compatible 供应商（任意 HTTP/HTTPS Base URL）；每家 Key 分别存主进程 `safeStorage` 密文（`userData/ai.json` v3，显式启用状态，默认未启用；v1/v2 自动迁移；设置里的「复制」经 `ai:copy-key` 由主进程解密后直接写系统剪贴板，明文不返回渲染层），模型目录与 models.dev 能力缓存 24h（`userData/ai-cache.json` v2），自定义模型能力可手动配置。内置 Agent 每个文档标签一条内存会话（不落盘、不进 `.sqraft`），模型返回的 tool_calls 复用同一套渲染层执行器、活动标签校验、只读拦截、单飞锁与画布反馈；每轮注入轻量环境（活动页 / 选区 / 严格 Token），按模型窗口 70%（`prompt + 预留输出`）压缩早期工具结果；视觉能力按 models.dev 元数据自动判定，未知/纯文本自动把 `screenshot` 降级为 `format:"text"`，视觉模型则把截图转成下一条 user 图片消息。内置 Agent 另有仅内置可用的本地文件上下文：`list_files` / `read_file` / `write_file`（`agentOnly`，不进外部 MCP 清单；`write_file` 只允许写当前文档同目录的 `design.md`），工作区根为当前已保存 `.sqraft` 所在目录（主进程 `workspace-roots.ts` 登记打开/保存过的目录），只接受工作区相对路径并在 realpath 后校验仍在根内，文本白名单 + 1MB 上限；同目录 `design.md`（或会话附加的同名文件）每轮通过 `readWorkspaceFile({ full: true })` 完整读取（≤1MB，不设固定字符/行数上限）并作为只读 UI 设计规范注入 system prompt；仅当当前模型上下文放不下时按 70% 窗口动态截断并提示，其他文件由 Agent 按需读取，根目录外文件由用户通过输入坞附件/拖入显式附加（只存会话内存）。输入坞附件支持图片、文本/HTML/MD、Word `.docx`、PPT `.pptx`、PDF `.pdf`：Word/PPT/PDF 经主进程 IPC `ai:extract-attachment` 交给独立 Electron `utilityProcess`（`main/ai/attachment-worker.ts` + `attachment-pool.ts`：串行排队、30 秒超时返回 `timeout`、应用退出终止；主进程事件循环不被同步解压/PDF 提取阻塞）解析为文本：`unpdf@1.9.1` 提取 PDF（CMap/标准字体来自固定版本 `pdfjs-dist@5.4.530`，经 `extraResources` 放到 `Resources/pdfjs/` 并由 worker 的本地 fs 工厂读取，支持中文/CID PDF）、`fflate` 解析 DOCX/PPTX Office XML；20MB/1MB/200 页/ZIP 体积限制；旧版 `.doc/.ppt`、加密/扫描 PDF、超时返回四语错误码；发送用户消息时渲染层将尚未注入的非 `design.md` 附件自动拼入请求（按模型上下文预算 25% 截断，剩余可用 `read_file @attached/<name>` 读取），不重复注入后续轮次；历史超过 70% 阈值时旧附件区块逐级压缩为元数据占位并重算 design.md 预算；解析中 chip 显示「解析中…」并禁用发送，解析计数按占位任务 id 记录、移除占位立即释放阻塞，旧解析结果丢弃。`design.md` 按钮发送固定指令走 Agent 对话与 `write_file` 链路；所有文件访问经主进程白名单 IPC（`ai:read-workspace-file` / `ai:list-workspace-files` / `ai:write-design-spec` / `ai:extract-attachment`，实现见 `main/ai/workspace-files.ts`、`main/ai/attachments.ts` + `main/ai/attachment-{service,pool,worker}.ts` 与 `renderer/agent-files.ts` + `renderer/agent-history.ts`），日志只记路径摘要、类型与元数据。

接入链路（ADR-0026）：

- 主进程跑 MCP server（自实现的最小协议层，不引 SDK），端点为 `http://127.0.0.1:<port>/mcp`，走规范 **Streamable HTTP**：`POST` 收 JSON-RPC，`initialize` 下发 `Mcp-Session-Id`，`DELETE` 结束会话；支持 `2025-11-25` / `2025-06-18` / `2025-03-26`，更老的版本按规范回落到最新受支持版本；
- 不提供 SSE：`GET /mcp` 返回 `405`，`POST` 直接回 `application/json`；应用退出时不广播通知；
- 会话空闲 30 分钟过期；界面上"在线"= 最近 2 分钟有请求的会话（HTTP 没有连接，只能按活动推断），详情最多列 5 条、其余只报数量；标签取 `initialize.params.clientInfo`；应用必须保持运行，没有 CLI 负责拉起；
- 端口默认 `7331`：显式填写的端口严格遵守（占用即报错），自动模式被占时向上顺延并持久化实际端口，界面显性告警；
- 安全：只绑 `127.0.0.1`，拒绝带 `Origin` 的请求，`Host` 只接受本机；**无 token**——同机其他用户也能连，这是相对 Unix socket 的显式取舍；
- 多客户端并存，所有工具调用进同一队列串行执行；单次调用 30s 超时；会话结束（`DELETE` / 过期）时排队中的调用直接丢弃；
- **一次工具调用只执行一次**：渲染层的监听宿主登记在 `globalThis` 上，重复安装先摘掉旧监听，并按主进程分配的调用号去重（同号的重复投递静默丢弃）。dev 热更新会重新执行渲染层模块，少了这一层，旧实例的监听会和新实例一起处理同一条调用——`create_node` 会落两个节点（返回 id 之外多一个没有子节点的副本）；
- **目标标签（`tabId`）**：除 `app_info` / `app_state` / `search_icons` 与仅内置 Agent 的文件工具 `list_files` / `read_file` / `write_file` 外，所有工具都带必填 `tabId`，值取 `app_state` 的 `active.tabId`。渲染层在分派前校验：缺失、或不是当前活动标签（含已打开但未激活的标签、已关闭的 id）就整次调用报错、文档零改动——用户切过标签后，agent 拿着旧上下文继续写不会被静默落到"碰巧活动"的那份稿上。校验通过后这次调用钉住该标签：执行器、导入、导出、变更清单都绑在那一份 `DocStore` 上，中途再切标签也不会把写入带到别的文档（`import_svg` / 带图节点这类 `await` 期间尤其重要）；`screenshot` 依赖当前画布，切走后明确报错而不是截另一份稿；agent 报告写回所属标签，切回来时由 `activateTab` 恢复；
- **参数契约**：执行器分派前按工具的 `input_schema` 校验，显式声明 `additionalProperties: false` 的层级出现未声明的键就整次调用失败——handler 不执行、不产生撤销步、文档零改动；错误点名键、路径（如 `effects[0].foo`）与该层可用参数，避免"返回 ok 但画布没动"。`oneOf` / `anyOf` 取最匹配的分支报错，没有 `additionalProperties` 的层级保持宽松；
- 工具清单与执行器都在渲染进程（`@sqraft/ai-tools` 的唯一真源），主进程只转发；截图只取文档层画布，不含编辑器叠加层。

**客户端配置写入**（ADR-0036）：配置面板可以勾选六个客户端，把名为 `sqraft` 的条目写进它们的用户级配置。每个客户端只有一条写路径：Claude Code / Codex 走官方非交互命令（显式 user scope），Grok Build（原 Cursor，仍写 `~/.cursor/mcp.json`）/ VS Code / Zed / OpenCode 走文件 adapter（JSONC 用 `jsonc-parser` 做范围编辑，保留注释）。写前备份到 `userData/mcp-backups/`，同目录临时文件 + rename，写后回读校验、失败还原；只增删 `sqraft` 这一条，不碰其它服务器与注释。所有权清单 `userData/mcp-clients.json` 记录写过谁，端口漂移时只同步清单内条目。渲染层只传 client id，路径与命令由主进程按白名单解析。四态（已连接 / 已写入 / 未接入 / 未检测到）由会话 label、回读结果与 App/配置目录检测共同推导。OpenCode 的 CLI 没有 `remove`，因此整体走文件 adapter。

**命令注册表与 ⌘K**：`shared/commands.ts` 是菜单、快捷键与命令面板共用的唯一 id 清单（渲染层动作 + 主进程命令）。面板五类结果——命令、页面、图层、Token、最近文件——由 `palette-search` / `palette-sources` 打分合并；图层 2 个字只扫活动页，3 个字起扩到全文并防抖；Token 结果跳到设计系统面板高亮。主进程命令经 `app:run-command` 校验 owner 后执行或转回渲染层。

**设置聚合**（ADR-0037，0.1.7 新增 AI 分类）：应用内模态 `SettingsHost.vue` 把语言、账号、AI（左侧供应商列表 + 右侧配置详情：官方 Key / 复制已保存 Key / 测试连接 / 清除，自定义供应商名称、Base URL、可选 Key、模型与能力；Key 输入框始终掩码，原「显示 / 隐藏」按钮已换成「复制」）、网络、MCP、快捷键、高级（数据目录 / 日志 / 图片缓存）收进分类，左侧导航 + 右侧内容；各分类用 `v-show` 常驻，切分类不重新挂载，MCP 客户端检测因此每个会话只跑一次。旧入口（菜单「配置 MCP…」、欢迎页按钮、工具栏键位图标、固定 `⌘/`）都变成跳分类的深层链接，`shortcutUi.open` 因此删除、开合只有 `settingsUi` 一个真源。只聚合 UI：键位仍存渲染层 `localStorage`，语言与 MCP 端口仍在 `preferences.json`，没有新增偏好 IPC；高级里的日志与缓存动作复用 `app:run-command`。「关于」保持独立，数据目录从中移到「高级」。`file` 组那 7 条有默认键位但原先没显示的命令也补进键位表，`app` 组仍不显示。

**操作日志**：会话创建、`tools/list`、每次 `tools/call` 的耗时与错误都以 `[mcp]` 单行写终端（info/warn → stdout，error → stderr）并追加到 `app.getPath("logs")/sqraft.log`（macOS `~/Library/Logs/Sqraft/`），不经 `console`。同一份日志还有两种来源：主进程事件标 `[app]`（生命周期、文件类 IPC、对话框），渲染层上报标 `[renderer]`（快捷键分发、保存链路、未捕获错误）——渲染层拿不到文件系统，只经 `app:log` 白名单通道发"事件 + 字段"。参数只记摘要——长字符串截断、`data:image` 折叠成类型与体积，规则单点在 `src/main/mcp/log.ts`；落盘与轮转（10MB × 10 个文件）在 `src/main/log-file.ts`，写失败静默降级为仅终端。身份来自客户端 `initialize` 的 `clientInfo`（如 `c1 claude-code/2.1`）。排障用的端口与进程信息写在 `userData/mcp.json`（0600），那不是客户端发现机制。帮助菜单的「打开日志目录」直接定位到日志。

工具清单（v1）。除 `app_info` / `app_state` / `search_icons` 与仅内置 Agent 的 `list_files` / `read_file` / `write_file` 外，下表每个工具都要求 `tabId`（见上一条），参数按各自的 `input_schema` 校验；外部 MCP 清单不包含这 3 个 `agentOnly` 文件工具（仍 44 个）：

| 工具 | 读/写 | 说明 |
|---|---|---|
| `read_document` | 读 | 作用域读取：`scope=page`（默认，当前页）/ `subtree` / `document`，配 `depth`（默认 1）与 `limit`（默认 200 / 上限 1000）；`nodes` 是先序扁平数组（每条带相对 `depth`），被截断时 `truncated` + hint。组件母版是文档根：`document` 只给摘要，看内部用 `scope=subtree`（`includeComponentTrees` 已弃用） |
| `search_nodes` | 读 | 按 `name` / `text` / `type` / `fillToken` / `strokeToken` / `componentId` 过滤（AND，至少一个），返回轻量命中行（id + 名称链 + 命中摘要），不返回子树与坐标 |
| `get_selection` | 读 | 画布当前选区：`activePageId`（当前活动页，不代表选区所属页面）+ 每个选中节点的 id / 名字 / 类型 / 世界坐标 / 尺寸；空选区给 hint。改还是走显式 `nodeId` |
| `get_tokens` | 读 | Token 集合与取值（每条 `value` + `darkValue?`）；没有 Token 时返回空表 |
| `define_token` | 写 | 新增/覆盖 Token（颜色接受 #hex 3/6/8 位、rgb/rgba；不能改类型） |
| `rename_token` | 写 | 重命名 Token，fill / stroke / 阴影颜色引用随动 |
| `delete_token` | 写 | 删除 Token。仍被节点引用时默认拒绝；`detach=true` 把引用冻结成当前取值的字面量再删（视觉不变，一条撤销） |
| `create_page` | 写 | 新建页面（省略名字按「页面 N」编号；位置默认接在最右侧） |
| `create_node` | 写 | 建节点（颜色可引用 Token，也可给字面量）；`kind=component` 不接受 `parentId`，省略坐标自动排到组件区；`kind=image` 给 `image.data`（base64，≤5MB）或 `image.url`（http/https 链接，字节不进文件） |
| `update_node` | 写 | 改属性与名字（页面 / 图层 / 组件；颜色规则同上）；图片可用 `crop` 改可见区域、`imageUrl` 换远程链接 |
| `delete_node` | 写 | 删除节点 |
| `duplicate_node` / `group_nodes` / `arrange_nodes` | 写 | 复制、分组/解组、对齐/分布 |
| `boolean_op` / `convert_to_path` | 写 | 并/差/交/排除烘焙成一个 `path`（`evenodd`，一次撤销），或把形状原地转成路径且保持 id；`boolean_op` 返回 `styleFrom` / `mergedStyles` / `anchorCount` |
| `move_node` | 写 | 换父级（等价画布拖动，世界坐标不变；自动布局容器默认进流） |
| `create_instance` / `swap_instance` / `detach_instance` | 写 | 组件实例的建立、替换与解绑 |
| `define_property` / `set_instance_prop` / `fill_slot` | 写 | 组件属性定义、实例属性覆盖、插槽填充；`set_instance_prop` 的 `propertyId` 命中变体属性时等价于切换变体 |
| `create_component_set` / `add_variant` | 写 | 把 2+ 根级主组件组成组件集合（组件名解析 `Property=Value`），复制现有变体并写入新的属性组合；切变体保留几何、属性值与同名覆盖 |
| `import_font` | 写 | 导入字体文件（base64，≤5MB），返回字族/字重/风格 |
| `inspect_layout` | 读 | 世界坐标、绝对定位、自动布局与 hug/fill 数据；同响应附 `diagnostics`（与写工具同一套规则） |
| `export_as` | 读 | 页面或选区导出成数据：`format:"png"` 给 data URL（`scale` 1/2/4），`format:"svg"` 给源码；选区透明底，页面导出只画该页、不含根级母版；背景模糊与 angular/diamond 渐变节点会被栅格化并列进 `rasterized` |
| `import_svg` | 写 | SVG 源码（≤5MB）导入成可编辑节点，包在一个 frame 里、一个撤销步；支持形状/路径/文本/本地 use/纯色与线性径向渐变；不支持的特性按元素栅格化并以图片节点落回原位，清单进 `rasterized` |
| `search_icons` | 读 | 在 2177 个内置 Lucide 图标里搜索（英文名 / 标签 / 中文别名，可带分类与 limit）；不要求 `tabId`。返回名字与少量标签，插入用 `insert_icon` |
| `insert_icon` | 写 | 按名字插入图标：`icon/<name>` 的 frame + 描边 path，可给 `pageId` / `parentId` / `size` / `x` / `y`；不认识的图标名返回先搜索的提示。一次调用一个撤销步 |
| `screenshot` | 读 | 离屏重绘文档为 PNG（不含编辑器叠加层）；可选 `region` 只截文档坐标下的某块。`format="text"` 给纯文本替代视图：区域内节点的世界坐标、解析后的填充/描边颜色、文字与诊断（最多 200 个） |
| `app_state` | 读 | 工作台状态：活动标签（名称 / 绝对路径 / 脏标记 / 外部改动 / 活动页 / 选区摘要）、全部标签与上限。文档类工具的 `tabId` 从这里取；与活动标签不一致的调用直接报错。agent 不能切标签、开文档、关标签；活动标签是 Home 时，文档类工具（含 `screenshot`、`export_as`）返回错误并列出已打开的标签名（ADR-0041） |
| `list_files` | 读（仅内置 Agent） | 列出当前文档工作区根内的白名单文本文件相对路径与当前会话显式附加的文件名；忽略隐藏目录/文件、`.git`、`node_modules`、`out`/`dist`/`release` 与符号链接，最多 200 条、深度 4；不要求 `tabId`，不进外部 MCP 清单 |
| `read_file` | 读（仅内置 Agent） | 读取工作区白名单 UTF-8 文本文件（≤ 1MB）或会话附加文件；`path` 为工作区相对路径或 `@attached/<name>`，可选 `startLine` / `endLine`（默认 500 行、单次最多 2000 行）；绝对路径、目录穿越与符号链接越界拒绝；不要求 `tabId` |
| `write_file` | 写（仅内置 Agent） | 只允许写当前文档同目录的 `design.md`（其他路径拒绝）；整份覆盖、写前读取现有内容、原子写、≤ 1MB；未保存文档与只读账号拒绝；写入后刷新渲染层 design.md 上下文；不要求 `tabId` |

**画布反馈**：写工具执行期间，画布在 UI 叠加层给这次调用的改动画青色虚线框——只取最外层节点（建一棵子树只描根框），页面本身不描（整页虚线没有信息量），`delete_node` 改描父容器（父容器是页面时同样跳过）；调用结束 480ms 淡出。顶部模块右端的 agent 状态胶囊（保存状态左侧）同时显示「客户端 · 工具名」，跨页或改动在视口外时多一个跳转按钮（切页 + 飞行定位到改动包围盒；跨页切页按 `activatePage` 既有规则清空选区，不额外选中改动节点；一次调用跨多页时只指向第一处改动），调用结束后残留 5 秒再回落到连接数。只读工具与失败的写调用都不碰画布，后者不留下"刚改了…"的字样。状态住在非响应式的 `renderer/canvas/agent-activity.ts`，因此不进 `RenderBackend`、不进导出，也不进 `screenshot`。

**Agent 光标**：MCP 调用成功后在画布 UI 叠加层播一次“在场感”动画——青色指针（`#0EA5E9` 系）+ 客户端名牌（`clientLabel`）+ 飞行短拖尾。写调用飞到本次改动节点并集中心，落点一次点击涟漪；没有画布落点的写操作（改 Token / 页面列表 / `create_page` 等）在原地呼吸脉冲。读调用：参数点名了节点 / 子树 / 页面（`read_document` 的 `subtreeId`/`pageId`、`inspect_layout` 的 `nodeIds`/`pageId`、`audit_props`）或结果给出了命中（`search_nodes` 的命中并集、`get_selection` 的选区）就飞过去做扫视环；纯数据调用（`app_info`、`app_state`、`get_tokens`、`list_interactions`、`search_icons`、`export_as`、`screenshot`、无结果搜索、默认整页读取）原地脉冲。失败或被拒的调用不播。目标不完整在视口内时复用 `flyTo` 平移居中（保持当前缩放，仅目标比视口还大时缩小）；用户正在拖拽/框选/平移缩放或输入文字时跳过镜头（目标已可见才照飞，屏幕外这次不飞），不排队补拍。窗口最小化 / 被遮挡到不可见、画布未挂载或被模态（设置、命令面板、导出对话框、演示）盖住时不播、不积压；失焦但窗口仍可见时照常播（agent 多在终端 / IDE 里跑，用户看着 Sqraft 窗口即可）；空闲时不显示，落地后停 3 秒（脉冲 1.8 秒）再淡出，下次从上次停留位置起飞（首次从视口右下角入场）。尺寸固定屏幕像素，画在最上层 canvas-ui 上，不挡真实交互。默认开启，「设置 → MCP」可关（`preferences.mcp.agentCursor`，IPC `prefs:agent-cursor`）；系统 `prefers-reduced-motion` 时自动降级为静态高亮（只留虚线框与胶囊），关闭同样不播也不跟镜头。与描边一样不进 `RenderBackend`、导出与 `screenshot`。状态在非响应式 `renderer/canvas/agent-cursor.ts`（纯函数决定落点 / 时间线 / 镜头方案），`mcp-host.ts` 在调用成功后构造提示经 `hooks.playAgentCursor` 交给 `CanvasView` 播放。

**撤销粒度**：一次工具调用里的多条命令通过 `DocStore.transact` 合并成单条撤销记录；事务失败时回滚，文档不会停在半成品状态。

**写入诊断**：事务提交后对这次 `changed` 里的节点（`shallow`：只查节点自身；`changed` 已含每个被动到的节点，新建子树与布局回写都会逐个加进去）跑 `@sqraft/core` 的纯函数 `diagnose()`（`ZERO_SIZE` / `TEXT_NO_FILL` / `TEXT_OVERFLOW` / `TOKEN_MISSING` / `OUTSIDE_PARENT`），非空时并进同一响应（每调用最多扫 2000 节点、报 20 条）。只警告、不回滚、不新建撤销步；文本度量由渲染层注入。`initialize` 的 `instructions` 承载跨工具的工作规则（先 `app_state` 取 `tabId`、先搜索再读取、处理诊断、无视觉用文本视图、优先用自动布局表达结构）。

**布局建议**：写工具的返回体还可能在诊断之外带 `layoutHints`——不是诊断，不阻塞、不改文档。判断条件是某个**没有自动布局**的 frame/component，其全部子项（≥3、都可见、非矢量插画、非 fill）沿一条轴线等距排开、交叉轴对齐且都在容器内；此时给出可直接传给 `update_node` 的 `suggested`（direction / gap / padding / crossAlign），按它加上布局后求解结果与当前摆放一致。只在父容器本身也被这次调用改动（新建子项、换父级、`arrange_nodes` 对齐/分布）时出现，单独改子项内容不会重复提醒；`import_svg` 的产物是插画，不提示。

**截图自检闭环**：agent 生成 → `screenshot` → 模型看图 → 修正命令。这是"AI 全流程"质量的下限保障。

**矢量路径**：`create_node` 的 `kind` 支持 `path`；多轮廓用 `contours` + `fillRule`（父容器坐标，整体替换），旧的 `points` / `closed` 只对单轮廓生效、多轮廓上会拒绝。`read_document` 回传 `vector: { contours, fillRule }`（节点本地坐标，回写要加节点 `x/y`）。`boolean_op` 把并/差/交/排除烘焙成普通 `path`（`evenodd`），`convert_to_path` 原地把形状换成路径且保持 id。颜色可引用 `fillToken` / `strokeToken`，也可给 `fill` / `stroke` 字面量；未给颜色时按 GUI 默认（开放描边、闭合填充）。

**参数化多边形**：`create_node` 的 `kind` 支持 `polygon`，用 `sides`（3–12，默认 3）指定边数、`width/height` 指定包围盒；`update_node` 可改 `sides`；`read_document` 回传 `sides`。默认填充 `#3366ff`，颜色规则与其它节点一致。

## 13. 性能预算

- 单文件 ≤ 5,000 节点，拖拽/缩放/滚动 60fps（中端笔记本）；拉伸目标：2 万节点可浏览；
- 打开 < 2s，内存 < 500MB；
- 手势期间命令走事务高频通道，不触发 Vue 全量响应（画布状态独立于响应式系统）。

## 14. 测试策略

- **布局求解 golden 测试**：手工构造布局用例集（含 wrap、min/max 边界），快照对比位置输出——求解器是纯函数，这是最便宜的高价值测试；
- **命令确定性测试**：随机命令序列重放两次，文档状态逐字节相等；文件"快照+重放"等价性测试；
- **矢量几何测试**：包围盒归一化（曲线紧包围盒，控制柄不参与）、宽高缩放、闭合约束、贝塞尔采样与命中，全部在 core 的纯函数层做（Node 下运行，不需 DOM）；
- **视觉回归**：示例文档渲染截图对比（pixelmatch 容差）；
- **工具层测试**：AI 工具 schema 校验（拒绝字面量色值等纪律）。

## 15. 已知风险

| 风险 | 等级 | 对策 |
|---|---|---|
| wrap + min/max 求解器复杂度 | 高 | M2 专项攻坚；迭代上限防死循环；golden 测试先行 |
| 中文断行/字体嵌入 | 中 | v1 限单一样式；断行先做基础规则，禁则完整版后置 |
| 各平台文件对话框差异 | 中 | 主进程统一封装，只有路径分隔符与文件名规则需要分平台 |
| 多模态截图反馈的模型差异 | 低 | 截图统一为定尺寸 PNG；工具结果结构化 |
| Canvas 2D 性能撞墙 | 低 | RenderBackend 抽象已就位，可换 WebGL2 后端不动文档模型 |

## 16. 桌面壳与进程边界

- **进程**：主进程（MCP 宿主、内置 Agent 模型客户端与 Key 存储、文件 IO、窗口/菜单/生命周期）＋ 渲染进程（文档真源、命令层、渲染器、AI 工具执行器、内置 Agent 会话循环）＋ preload（白名单桥）。主进程不持有 `DocState`。
- **IPC**：通道名与请求/响应类型集中在 `shared/ipc`，preload 只暴露 `window.sqraft` 一个对象；渲染层拿不到 `require` 与任意 IPC。安全基线见 ADR-0019。
- **文件**：主进程负责系统对话框、字节搬运、原子写与 mtime 比对；`.sqraft` 的序列化/解析/迁移只在渲染层。全手动保存，无自动写回、无崩溃恢复。另存为在写盘**之前**比对其它标签已占用的路径（`samePath`，macOS / Windows 忽略大小写）：命中就返回 `conflict`、不改文件，避免两个标签指向同一份稿、互相覆盖。
- **窗口**：单窗口多标签（Home + 文档标签，ADR-0041）；**每次启动把窗口铺满它上次所在那块屏的工作区**（不是 macOS 全屏模式，菜单栏与 Dock 仍在）；`⌘W` 关闭当前标签、在 Home 上等于关窗，`⌘Q` 退出；多个脏标签时关窗/退出用一个聚合对话框（保存全部 / 全部不保存 / 取消），`CloseGuard` 的上报是 `{ anyDirty, activeName, activeDirty }`；单实例转发打开请求；窗口位置与最近列表存 `userData/preferences.json`。macOS 用 `hiddenInset` 标题栏（左上红绿灯 + 58px 留白 + 拖拽条）；Windows 用系统默认标题栏（保留最小化 / 最大化 / 关闭按钮），原生菜单栏已移除，菜单由顶栏左上角 `≡` 按钮打开；应用内不留 macOS 那段红绿灯留白（ADR-0033）。快捷键在 Windows 上显示为 `Ctrl+Shift+Z` 形式，内部存储仍是同一套规范串。
- **欢迎页（Home 标签）**：常驻标签栏第 1 位、不可关闭（ADR-0041）；一张居中的玻璃卡分左右两栏。左栏是文档入口——品牌、新建 / 打开（带快捷键提示）、**最近 6 条（3×2，带当前活动页封面与相对时间，按文件修改时间排序，可两步清空）**、三个示例卡；右栏是 agent 接入——服务状态（监听中 / 在线会话数）、工具数、可复制的 endpoint、已检测客户端、三条提示词（未接入时作为「接入后可以这样用」的预览，复制始终可用）与设置深层链接。封面在保存 / 打开时由渲染层画成 480×300，主进程按「路径 + mtime」缓存在 `userData/thumbnails/`，旧文件打开后补一张，外部改过或已被移动的文件显示占位 / 置灰。三态（未启动 / 等待接入 / 已连接）见 ADR-0021 与 ADR-0026。
- **出网**（ADR-0050）：主进程的外网请求只有两条实现路径——`main/net/client.ts`（`net.request`，Chromium 栈，跟随系统代理 / `setProxy`）与 `main/image-cache.ts`（同样是 `net.request`，带逐跳主机校验）。主进程全局 `fetch` 是 Node/undici，**不经过任何代理设置**，0.1.3 起更新器已从 `fetch` 迁走；新增出网点不要再用全局 `fetch`。代理是一处配置（同一份规则同时下发给 `session.defaultSession` 与主进程出网专用的无缓存 session，后者由 `fromPartition("sqraft-http", { cache: false })` 创建；设置 → 网络：跟随系统 / 直连 / 手动 http·https·socks5，环境变量仅作最低优先级），改设置立即生效（代理规则变化会断开在途请求，只改凭据 / 绕过列表不打断）、绝不自动回退；密码用 `safeStorage` 加密后存 `preferences.json` 的 `network` 段，`login` 事件只应答配置里的那台代理；系统代理由 `net/system-proxy.ts` 只读探测（Windows WinINET 注册表 / macOS `scutil --proxy`），仅用于界面展示。
- **菜单与快捷键**：系统级动作走菜单 role；文档编辑类动作仍由渲染层注册表独占，菜单点击只发送同一个动作 id（ADR-0011 的桌面补充）。
- **MCP**：主进程协议层 + 本机 Streamable HTTP（`127.0.0.1:<port>`），详见 ADR-0026 与 §12。
- **更新**（ADR-0029 / ADR-0033 / ADR-0049）：主进程负责检查（`releases/latest/download/latest.json`）：启动后 5 秒尝试查一次（受同一个 4 小时闸门约束，距上次成功不足 4 小时会跳过），运行期每 4 小时轮询、系统唤醒后补查，两次自动检查之间至少隔 4 小时（`CHECK_MIN_INTERVAL_MS`，`lastCheckAt` 只在成功检查后写）；就绪后轮询停链，手动「帮助 → 检查更新…」不受限制。设置里可关闭自动下载（`update.autoDownload`，关闭后只提示、走 `available`）；发现新版本直接后台下载（不再等待窗口失焦），7 天提醒仍等失焦再弹。macOS 会按 `process.arch` 下载对应架构的 zip（arm64 / x64）并校验 sha256、退出时用 detached 脚本替换 `.app`；备份 + 启动标记（60 秒）构成回滚：新版本没跑起来就换回旧包。Windows 用户级安装会后台下载并校验 NSIS 安装包，用户点「现在重启」后打开可见的安装器并退出应用，由用户在向导中完成安装；普通关闭窗口不打开安装器。Program Files 等不可写目录退化为只提示并引导手动安装。清单可选 `minOS`（如 `"12.0"`）：0.1.2 起在可安装平台比较当前 macOS 版本，低于它或读不到系统版本时状态为 `incompatible`、不下载，界面提示并要求升级系统；此时「前往下载」打开 Releases 列表而不是 `/latest`（ADR-0049）。渲染层只显示状态、触发重启或打开下载页，不碰文件系统；`ready` / `available` / `incompatible` 时在顶栏下方显示非模态更新横幅（下载中不提示），关闭按版本记住（`update.bannerDismissedVersion`），工具栏胶囊保留。只承诺 macOS arm64 / x64 的同架构就地更新；清单里没有当前架构的包时退化为「只提示、手动下载」（macOS 包自 2026-11 起用 Developer ID 签名并通过 Apple 公证，见 ADR-0034；替换脚本落位前校验新包签名与 Team）；只读位置（dmg 挂载点）提前拒绝。
- **打包**（ADR-0033）：electron-builder，`appId com.yjsoft.sqraft`；asar 打包，没有需要放到 asar 外的可执行文件。macOS 出 arm64 与 x64 各一套 dmg + zip（zip 供自动更新，命名为 `Sqraft-<version>-macos-<arch>.dmg|zip`）；Windows 出 x64 的 NSIS 安装器（`Sqraft-<version>-windows-x64-setup.exe`，per-user、可改目录、四语安装器、关联 `.sqraft`、卸载保留用户数据）。Windows 包必须在 Windows 机器上构建（`pnpm dist` 按宿主平台出包，不交叉构建），`release/` 是上传前的唯一产物收件箱。`verify-pack` 同时支持 `.app` 与 `win-unpacked` 两种布局。Electron 运行时由 electron-builder 自己按架构下载（ADR-0046 删掉了 `electronDist` 复用），源固定为 `electronDownload.mirror` 的 npmmirror——默认的 github.com 在国内不可达，首次出包会卡在下载阶段。
- **构建期防护**（ADR-0030）：三个入口都 esbuild 压缩、不生成 sourcemap；`dependencies` 必须为空（渲染层与主进程的依赖全在构建期 bundle 进去，成品不含 `node_modules`）；`afterPack` 翻转 Electron fuse（禁 `RunAsNode` / `NODE_OPTIONS` / 调试参数，只允许从 asar 加载）。`scripts/verify-pack.mjs` 在发版链路里断言以上全部成立，不成立就中止。`.sqraft` 仍是明文 zip。
- **版本与标识**：版本号唯一真源是 `apps/desktop/package.json`（手动修改；`pnpm release` 只读、不接受版本参数）；发版的硬门槛是 `docs/releases/vX.md` 存在且非空，脚本不检查本地分支、工作区或 tag，`latest.json` 也不记录 commit；`appId` 沿用 `com.yjsoft.sqraft`——0.0.2 起已对外使用，改名会让已装用户被 macOS 当成另一个应用，因此保持不变。
- **界面语言**（ADR-0031）：`zh-CN` / `en-US` / `ja-JP` / `ko-KR`，`auto` 跟随系统（`zh*` / `ja*` / `ko*`，其余英文）+ 设置面板手动覆盖；主进程与渲染层共用 `src/shared/i18n` 的类型化字典，界面文案一律走 `t()`；界面与新建文本按语言切换 CJK 字体栈，日文换行带轻量禁则；日志、MCP 工具描述、README/docs 与更新说明不在本地化范围。核心对用户可触发的错误抛 `AppError`，界面按 code 翻译。

## 17. 原型链接与演示模式

- **数据**：`DocNode.interactions?: Interaction[]`（ADR-0032）。每条是 `{ id, trigger: "click", action: "navigate" | "back", targetId?, transition: { type: "instant" | "dissolve", durationMs } }`；`targetId` 只能是 `page` 节点。页面另有 `scrollDirection?: "none" | "vertical" | "horizontal"`，只影响演示模式。数组是**整组替换**语义（与 `patch.style` 同纪律）。
- **校验**：`packages/core/src/interaction.ts` 的 `normalizeInteractions` 是唯一入口——条数、id 唯一性、目标类型、不能指向自己所在页面、转场白名单、时长夹紧。`DocStore.validateOne` 抛错、`applyOne` 归一化；GUI 与 MCP 共用。
- **引用完整性**：`node.delete` 删除页面前先展开引用清理（同一事务）；`node.reparent` 离开页面子树时清掉子树链接；跨文档粘贴丢弃找不到目标的链接；实例物化不复制母版链接。
- **编辑入口**：右栏「设计 / 原型」两个 tab（`ui.inspectorTab`）。原型 tab 编辑第一条交互（目标页 / 返回上一屏、转场、时长），第 2 条起只读；选中页面时改为「滚动」下拉。画布上选中或悬停热区时画正交连线（目标页不可见则退化为胶囊），悬停会向上冒泡到热区祖先。
- **演示模式**（`ui.presenter = { pageId, scroll, stack }`，纯 UI 状态）：`Presenter.vue` 覆盖整个窗口，用 `drawDocument(..., { onlyPageIds })` + `pageFitViewport` 画单页，裁到页面矩形后应用滚动位移；命中从页面子树向下找、再向上冒泡；`←` 退栈、`H` 高亮热区、`Esc` 退出。不写文档、不改选区与视口，退出即卸载。
- **让位规则**：`ui.presenter` 非空时，快捷键分发器与画布的 `onKey` 都直接 return——两道显式闸门，不依赖事件捕获顺序。
- **AI**：`set_interaction` / `remove_interaction` / `list_interactions`；`read_document` 的节点摘要带 `links`。一次工具调用 = 一个撤销步。
