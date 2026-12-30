/**
 * 工具清单（MCP `tools/list` 的唯一真源）：JSON Schema + 描述。
 * 执行器在 handlers/ 下按工具名分派；两边要一起改。
 */
import { NODE_TYPES } from "@sqraft/core";
import { ICON_CATEGORY_IDS } from "./icon-categories";


/** search_nodes 的 type 过滤白名单：直接取 core 的运行时类型表，新增类型不会漏。 */
export const SEARCH_TYPES: ReadonlySet<string> = new Set(NODE_TYPES);

/** create_node / update_node 共用的排版与外观字段。 */
const STYLE_SCHEMA: Record<string, unknown> = {
  fillToken: { type: "string", description: "填充色的 Token 名，如 color/primary；与 fillGradient / fill 三选一，Token 优先" },
  fillGradient: {
    type: "object",
    description:
      "渐变填充（linear/radial/angular/diamond）；坐标 0–1 相对节点包围盒，stops 2–16 个。与 fillToken / fill 三选一，Token 优先、渐变次之。严格模式下 stop 必须引用 Token。",
    properties: {
      type: { type: "string", enum: ["linear", "radial", "angular", "diamond"] },
      from: { type: "object", description: "{x,y}，0–1" },
      to: { type: "object", description: "{x,y}，0–1；radial/angular/diamond 表示边界/角度/半宽" },
      focus: { type: "object", description: "{x,y}，可选，radial 焦点" },
      stops: {
        type: "array",
        items: {
          type: "object",
          properties: {
            offset: { type: "number", description: "0–1" },
            color: { type: "object", description: "{token} 或 {value}" },
          },
          required: ["offset", "color"],
        },
      },
    },
    required: ["type", "from", "to", "stops"],
  },
  fill: { type: "string", description: "填充色的字面量（如 #3366ff）；没有设计系统时直接给色值" },
  strokeToken: { type: "string", description: "描边色的 Token 名；与 strokeGradient / stroke 三选一，Token 优先" },
  strokeGradient: { type: "object", description: "渐变描边，格式与 fillGradient 相同" },
  stroke: { type: "string", description: "描边色的字面量（如 #1a1a1a）" },
  strokeWidth: { type: "number", description: "描边线宽" },
  fontSizeToken: { type: "string", description: "字号的数值 Token 名，如 size/body；与 fontSize 同时存在时 Token 优先" },
  lineHeightToken: { type: "string", description: "行高的数值 Token 名；绑定后行高单位若为 auto 会自动切到 px" },
  letterSpacingToken: { type: "string", description: "字距的数值 Token 名" },
  paragraphSpacingToken: { type: "string", description: "段距的数值 Token 名" },
  strokeWidthToken: { type: "string", description: "描边线宽的数值 Token 名" },
  cornerRadiusTokens: {
    type: "object",
    description: "逐角绑定数值 Token；null 表示解绑该角，省略则保持原绑定",
    properties: {
      topLeft: { oneOf: [{ type: "string" }, { type: "null" }] },
      topRight: { oneOf: [{ type: "string" }, { type: "null" }] },
      bottomRight: { oneOf: [{ type: "string" }, { type: "null" }] },
      bottomLeft: { oneOf: [{ type: "string" }, { type: "null" }] },
    },
    additionalProperties: false,
  },
  cornerRadius: {
    description: "圆角：数字表示四角统一；也可传 { topLeft, topRight, bottomRight, bottomLeft }",
    oneOf: [
      { type: "number" },
      {
        type: "object",
        properties: {
          topLeft: { type: "number" },
          topRight: { type: "number" },
          bottomRight: { type: "number" },
          bottomLeft: { type: "number" },
        },
        additionalProperties: false,
      },
    ],
  },
  fontFamily: { type: "string", description: "受控字体栈，如 'Geist Variable', 'PingFang SC', sans-serif" },
  fontWeight: { type: "number", description: "100–900" },
  fontStyle: { type: "string", enum: ["normal", "italic"] },
  fontSize: { type: "number" },
  lineHeight: { type: "number" },
  lineHeightUnit: { type: "string", enum: ["auto", "px", "percent"] },
  letterSpacing: { type: "number" },
  letterSpacingUnit: { type: "string", enum: ["px", "percent"] },
  paragraphSpacing: { type: "number" },
  textAlign: { type: "string", enum: ["left", "center", "right", "justify"] },
  textVerticalAlign: { type: "string", enum: ["top", "middle", "bottom"] },
  textCase: { type: "string", enum: ["none", "upper", "lower", "title"] },
  textDecoration: { type: "string", enum: ["none", "underline", "strikethrough"] },
  textAutoResize: { type: "string", enum: ["auto-width", "auto-height", "fixed"] },
  listType: { type: "string", enum: ["none", "bulleted", "numbered"] },
  truncate: { type: "boolean" },
  effects: {
    description:
      "节点效果列表，从下到上依次施加：投影 drop-shadow、内阴影 inner-shadow、图层模糊 layer-blur、背景模糊 backdrop-blur。传 [] 清空。阴影颜色优先用 fillToken 引用 Token，也可以给 color 字面量。",
    type: "array",
    items: {
      oneOf: [
        {
          type: "object",
          properties: {
            type: { type: "string", enum: ["drop-shadow", "inner-shadow"] },
            visible: { type: "boolean" },
            x: { type: "number", description: "偏移 X（文档单位）" },
            y: { type: "number", description: "偏移 Y（文档单位）" },
            blur: { type: "number", description: "模糊半径（文档单位，≥0）" },
            spread: { type: "number", description: "扩散（文档单位，可为负）" },
            fillToken: { type: "string", description: "阴影颜色的 Token 名，如 color/shadow；与 color 二选一，Token 优先" },
            color: { type: "string", description: "阴影颜色的字面量，如 #1a1a1a；与 fillToken 二选一" },
          },
          required: ["type"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            type: { type: "string", enum: ["layer-blur", "backdrop-blur"] },
            visible: { type: "boolean" },
            radius: { type: "number", description: "模糊半径（文档单位，≥0）" },
          },
          required: ["type"],
          additionalProperties: false,
        },
      ],
    },
  },
};

/** 节点几何/布局字段。 */
const NODE_SCHEMA: Record<string, unknown> = {
  x: { type: "number" },
  y: { type: "number" },
  width: { type: "number" },
  height: { type: "number" },
  rotation: { type: "number", description: "旋转角度（度）" },
  opacity: { type: "number", description: "0–1" },
  visible: { type: "boolean" },
  locked: { type: "boolean" },
  clip: { type: "boolean", description: "仅 frame/component：裁剪子节点" },
  themeMode: {
    type: ["string", "null"],
    enum: ["light", "dark", null],
    description:
      "主题覆盖（仅 page / frame）：light / dark 覆盖文档默认主题，null 删除覆盖、回到继承。其它节点类型会被拒绝",
  },
  layoutSizingW: { type: "string", enum: ["fixed", "hug", "fill"] },
  layoutSizingH: { type: "string", enum: ["fixed", "hug", "fill"] },
  layoutMinW: { type: "number" },
  layoutMinH: { type: "number" },
  layoutMaxW: { type: "number" },
  layoutMaxH: { type: "number" },
  layoutAbsolute: { type: "boolean" },
  layout: {
    type: "object",
    description: "自动布局：只允许 frame/component。padding 支持数字或四边对象。",
    properties: {
      direction: { type: "string", enum: ["horizontal", "vertical"] },
      gap: { type: "number" },
      gapToken: { type: "string", description: "间距的数值 Token 名" },
      crossGapToken: { type: "string", description: "换行行距的数值 Token 名" },
      paddingTokens: {
        type: "object",
        description: "逐边绑定内边距数值 Token；null 表示解绑该边，省略则保持原绑定",
        properties: {
          top: { oneOf: [{ type: "string" }, { type: "null" }] },
          right: { oneOf: [{ type: "string" }, { type: "null" }] },
          bottom: { oneOf: [{ type: "string" }, { type: "null" }] },
          left: { oneOf: [{ type: "string" }, { type: "null" }] },
        },
        additionalProperties: false,
      },
      padding: {
        oneOf: [
          { type: "number" },
          {
            type: "object",
            properties: {
              top: { type: "number" },
              right: { type: "number" },
              bottom: { type: "number" },
              left: { type: "number" },
            },
            additionalProperties: false,
          },
        ],
      },
      mainAlign: { type: "string", enum: ["start", "center", "end", "space-between"] },
      crossAlign: { type: "string", enum: ["start", "center", "end", "stretch"] },
      wrap: { type: "boolean" },
      crossGap: { type: "number" },
      alignContent: { type: "string", enum: ["start", "center", "end", "space-between", "stretch"] },
    },
    additionalProperties: false,
  },
};

/**
 * `create_node` 能建的类型（唯一真源：schema 的 enum 与运行期白名单都从这里取）。
 * 与 core 的 `NODE_TYPES` 不同：这里**不含** page / group / star / instance——
 * 那些由别的工具或画布手势负责，`create_node` 建不出来。
 */
export const CREATABLE_KINDS = [
  "frame",
  "rect",
  "ellipse",
  "polygon",
  "line",
  "path",
  "text",
  "image",
  "component",
  "slot",
] as const;

export type CreatableKind = (typeof CREATABLE_KINDS)[number];

/**
 * `create_node` / `create_nodes` 共用的节点入参：不含父子关系
 * （`create_node` 用工具级 `parentId`，`create_nodes` 用嵌套 `children`）。
 * 两处必须同源——批量工具的入参一旦与单建分叉，agent 就得记两套规则。
 */
/** 路径锚点的 schema（points / contours 共用）。 */
const ANCHOR_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    x: { type: "number" },
    y: { type: "number" },
    inX: { type: "number" },
    inY: { type: "number" },
    outX: { type: "number" },
    outY: { type: "number" },
  },
  required: ["x", "y"],
  additionalProperties: false,
};

/** 多轮廓路径：读侧始终返回 contours；写入时整体替换，坐标与 points 相同（父容器）。 */
const CONTOURS_SCHEMA: Record<string, unknown> = {
  type: "array",
  minItems: 1,
  description: "整条路径的多条轮廓（父容器坐标，与 points 相同）；带洞形状由多条轮廓 + fillRule 表达",
  items: {
    type: "object",
    properties: {
      closed: { type: "boolean", description: "这条轮廓是否闭合，默认 false" },
      anchors: { type: "array", minItems: 2, items: ANCHOR_SCHEMA },
    },
    required: ["anchors"],
    additionalProperties: false,
  },
};

const FILL_RULE_SCHEMA: Record<string, unknown> = {
  type: "string",
  enum: ["nonzero", "evenodd"],
  description: "多轮廓的填充规则：nonzero（默认，按环绕方向）或 evenodd（奇偶，布尔结果使用）",
};

const NODE_ARGS: Record<string, unknown> = {
  kind: { type: "string", enum: [...CREATABLE_KINDS] },
  name: { type: "string", description: "slot 必填且组件内唯一" },
  sides: { type: "number", description: "kind=polygon 的边数，3–12，默认 3" },
  text: { type: "string", description: "kind=text 时的文案" },
  image: {
    type: "object",
    description:
      "kind=image 时二选一：data（base64，不含 data: 前缀）+ mimeType（上限 5MB），或 url（http/https 链接，字节不进文件，按需抓取并缓存在本机）",
    properties: {
      data: { type: "string" },
      mimeType: { type: "string" },
      url: { type: "string", description: "http/https 图片地址；懒加载，断网时用本地缓存" },
    },
    additionalProperties: false,
  },
  closed: { type: "boolean", description: "单轮廓 path 的闭合（与 points 搭配）；用 contours 时不可给，闭合写在每条轮廓上" },
  points: {
    type: "array",
    minItems: 2,
    description: "kind=path 的锚点，父容器坐标；x/y 必填，inX/inY/outX/outY 为相对锚点的手柄偏移",
    items: ANCHOR_SCHEMA,
  },
  contours: CONTOURS_SCHEMA,
  fillRule: FILL_RULE_SCHEMA,
  ...NODE_SCHEMA,
  ...STYLE_SCHEMA,
};

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  readonly?: boolean;
  /** 只给内置 Agent 对话使用，不进入外部 MCP 工具清单 */
  agentOnly?: boolean;
}

const rawTools: ToolDefinition[] = [
  {
    name: "read_document",
    description:
      "读取文档的一段：默认只读当前页的一层（scope=page、depth=1），大稿不要整篇读。用 scope=subtree + subtreeId 读任意子树（页面、画板、分组、组件母版、实例内节点都行）；scope=document 只给页面与组件摘要（nodeCount / tokenCount）。nodes 是先序扁平数组，每条带相对 depth；到 limit 停下时 truncated=true 并给 hint。组件是文档根节点、不在页面树里：看母版内部用 scope=subtree，不要再用 includeComponentTrees（已弃用）。实例带 componentId / propValues / overrides，插槽带 slotFilled；样式里的 fontSize / gap / padding 等是 Token 缺失时的回退字面量，实际值看对应的 *Token 与 get_tokens。返回 JSON 字符串。",
    readonly: true,
    input_schema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["page", "subtree", "document"],
          description: "page=读一个页面（默认）；subtree=读任意节点子树；document=只给页面与组件摘要",
        },
        pageId: { type: "string", description: "scope=page 时读哪个页面，缺省为当前活动页" },
        groupId: { type: "string", description: "scope=document 时按页面分组过滤页面摘要" },
        subtreeId: { type: "string", description: "scope=subtree 时的根节点 id（含自身）" },
        depth: {
          type: "number",
          description: "从作用域根往下走几层，0–8，默认 1（只含直接子节点）；越界夹紧",
        },
        limit: { type: "number", description: "最多返回多少节点，1–1000，默认 200；越界夹紧" },
        includeComponentTrees: {
          type: "boolean",
          description: "已弃用：不再展开母版子树，改用 scope=subtree + subtreeId",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_nodes",
    description:
      "按条件在文档里找节点，返回轻量命中行：id / name / type / parentId / rootKind / rootId / path（名称链）/ match（field + snippet）。不返回子树、不带坐标——要看内容再用 read_document({scope:\"subtree\", subtreeId:<hit id>})。所有条件之间是 AND，至少给一个：name / text 是大小写不敏感子串，type / fillToken / strokeToken / componentId 是精确匹配（type 可给数组）。默认搜所有页面与组件母版（visible:false 的节点连同子树跳过，includeHidden=true 才包含）；pageId 限定单页。命中到 limit 即停，hasMore 表示还有更多。返回 JSON 字符串。",
    readonly: true,
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "节点名，大小写不敏感子串" },
        text: { type: "string", description: "文本节点的内容，大小写不敏感子串" },
        type: {
          description: "节点类型，精确匹配；可以给一个字符串或类型数组",
          oneOf: [
            { type: "string", enum: [...SEARCH_TYPES] },
            { type: "array", items: { type: "string", enum: [...SEARCH_TYPES] } },
          ],
        },
        fillToken: { type: "string", description: "填充 Token 的完整 path，精确匹配，如 color/primary" },
        strokeToken: { type: "string", description: "描边 Token 的完整 path，精确匹配" },
        componentId: { type: "string", description: "实例引用的母版 id，或母版自身的节点 id" },
        pageId: { type: "string", description: "只在某个页面里搜；缺省搜所有页面 + 组件母版" },
        groupId: { type: "string", description: "只在某个页面分组内的页面里搜（与 pageId 二选一）" },
        includeHidden: { type: "boolean", description: "是否包含 visible:false 的节点，默认 false" },
        limit: { type: "number", description: "最多返回多少条命中，1–200，默认 20；越界夹紧" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_selection",
    description:
      "读取画布当前选区（用户正在选中的节点），返回活动页 id 与每个选中节点的摘要：id / name / type / parentId / 世界坐标 x,y / width / height / locked / visible，实例还带 componentId、实例子孙带 mainId。仅在消息没有提供选中节点 id 时需要确认选区；内置 Agent 的 <selected_node_context> 已给出 node_id 时直接使用该 id，不要重复调用。选区为空时给空数组与 hint。只读。",
    readonly: true,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "set_interaction",
    description:
      "给页面里的图层设置一条「点击后」原型链接（演示模式里生效）：action=navigate 跳到 targetPageId，action=back 返回上一屏。只改写该图层的第一条点击交互，其余交互保持不动；一次调用 = 一个撤销步。热区必须在页面子树里（主组件、实例内部的图层不能挂链接），目标必须是页面，且不能是自己所在的页面。",
    input_schema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "热区图层 id，必须位于页面里" },
        action: {
          type: "string",
          enum: ["navigate", "back"],
          description: "navigate = 跳到目标页面；back = 返回上一屏（出栈）",
        },
        targetPageId: { type: "string", description: "目标页面 id；action=back 时不要传" },
        transition: {
          type: "string",
          enum: ["instant", "dissolve"],
          description: "转场方式：instant 瞬间切换，dissolve 淡入；默认 dissolve",
        },
        durationMs: { type: "number", description: "淡入时长（60–2000 毫秒）；instant 时忽略" },
      },
      required: ["nodeId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_interaction",
    description: "移除图层上的全部点击交互（可撤销）。",
    input_schema: {
      type: "object",
      properties: { nodeId: { type: "string" } },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_interactions",
    description:
      "列出文档里所有原型链接：每条带热区节点、所在页面、目标页面（或 back）、转场与时长；同时给出每个页面的滚动方向（none / vertical / horizontal）。只读。",
    readonly: true,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "app_info",
    description:
      "读取当前 Sqraft 应用的只读元信息：应用名、版本、文件格式版本、运行平台。排障第一步——确认 agent 连的是哪个版本，再决定是不是版本太旧导致工具行为不一致。",
    readonly: true,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_tokens",
    description:
      "读取设计 Token 集合与取值；没有 Token 时返回空表。每项是 { path, type, value, darkValue? }：value 是浅色列，darkValue 是深色列（缺省回退浅色）。颜色 / 渐变可以带两列，数值只有一列。value 形如 { alias: \"color/base\" } 时表示这是一个指向同类型 Token 的别名。样式可以引用 Token（fillToken / strokeToken），也可以直接给 fill / stroke 字面量。",
    readonly: true,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "define_token",
    description:
      "新增或覆盖一个设计 Token。path 形如 color/primary、spacing/md（至少含一个 /，不能有空格或空段）；type=color 时 value 接受 #hex（3/6/8 位）、rgb() / rgba()（带 alpha 也可用 8 位 hex），type=number 时接受有限数值，type=gradient 时 value 传 { type: \"linear\" | \"radial\" | \"angular\" | \"diamond\", from, to, focus?, stops }（坐标相对节点包围盒 0–1，2–16 个色标，色标颜色可引用颜色 Token）。颜色与渐变可以再给可选的 darkValue 作为深色列（格式同 value），数值 Token 只有一列、给 darkValue 会被拒绝。已存在的同类型路径覆盖取值（可撤销），只给 value 时保留原来的深色列，传 darkValue: null 可清掉；不能把已有 Token 改成另一种类型。数值 Token 可被 fontSizeToken / lineHeightToken / letterSpacingToken / paragraphSpacingToken / strokeWidthToken / cornerRadiusTokens / gapToken / crossGapToken / paddingTokens 引用；颜色与渐变 Token 可被 fillToken / strokeToken 引用。严格模式下渐变 Token 的色标必须引用颜色 Token。",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Token 路径，如 color/primary" },
        type: { type: "string", enum: ["color", "number", "gradient"] },
        value: {
          description: "color 传字符串，number 传数字，gradient 传 { type, from, to, focus?, stops }",
          oneOf: [{ type: "string" }, { type: "number" }, { type: "object" }],
        },
        darkValue: {
          description:
            "可选：深色列的取值，格式同 value；缺省即与 value 同值。数值 Token 不支持（会报 TOKEN_MODE_UNSUPPORTED），传 null 清掉已有的深色列",
          oneOf: [{ type: "string" }, { type: "number" }, { type: "object" }, { type: "null" }],
        },
      },
      required: ["path", "type", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "audit_props",
    description:
      "盘点散落值（只读）：按属性列出不重复取值、出现次数与样本节点。scope=document 覆盖全部页面与组件母版，page 只到该页子树，subtree 只到某个节点子树。props 白名单：fill / stroke / fontSize / lineHeight / letterSpacing / paragraphSpacing / strokeWidth / cornerRadius / gap / padding（缺省全给；文字颜色就是 fill）。每组的 value 是规范化后的取值（颜色小写 #rrggbb），tokenRefs 非空表示这组已经绑在 Token 上、tokenRefs 为空才是真正的散落值。groupNear=true 时对颜色额外给 near 分组（OKLab ΔE 2 以内）。不盘点渐变与特效颜色。",
    readonly: true,
    input_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["document", "page", "subtree"], description: "缺省 document" },
        pageId: { type: "string", description: "scope=page 时的页面 id" },
        subtreeId: { type: "string", description: "scope=subtree 时的节点 id" },
        props: {
          type: "array",
          items: {
            type: "string",
            enum: ["fill", "stroke", "fontSize", "lineHeight", "letterSpacing", "paragraphSpacing", "strokeWidth", "cornerRadius", "gap", "padding"],
          },
          description: "要盘点的属性；缺省全给",
        },
        groupNear: { type: "boolean", description: "对颜色做近似分组（只报告，不合并）" },
        includeHidden: { type: "boolean", description: "连隐藏节点一起盘点，缺省 false" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "replace_props",
    description:
      "把散落值批量归一到 Token（或改成另一个字面量）。replacements 的每一项是 { prop, from, to }：from / to 都可以是字面量或 { token: \"color/primary\" }。目标 Token 必须已存在（先用 define_token），且类型要匹配（颜色属性配 color Token，数值属性配 number Token）。只改纯色 fill / stroke 与数值属性（含逐角 / 逐边的未绑定项）；渐变、特效颜色、已绑 Token 的节点（除非 from 就是那条 Token）跳过并在 skipped 里按原因计数。严格模式下 to 必须是 Token。整次调用一个撤销步。",
    input_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["document", "page", "subtree"], description: "缺省 document" },
        pageId: { type: "string", description: "scope=page 时的页面 id" },
        subtreeId: { type: "string", description: "scope=subtree 时的节点 id" },
        replacements: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              prop: {
                type: "string",
                enum: ["fill", "stroke", "fontSize", "lineHeight", "letterSpacing", "paragraphSpacing", "strokeWidth", "cornerRadius", "gap", "padding"],
              },
              from: { description: "要替换的原值：字面量或 { token }", oneOf: [{ type: "string" }, { type: "number" }, { type: "object" }] },
              to: { description: "目标值：字面量或 { token }（严格模式下只接受 Token）", oneOf: [{ type: "string" }, { type: "number" }, { type: "object" }] },
            },
            required: ["prop", "from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["replacements"],
      additionalProperties: false,
    },
  },
  {
    name: "rename_token",
    description:
      "重命名设计 Token；节点里对旧路径的 fill / stroke / 阴影颜色引用会一起改过去，数值引用（*Token）也会同步（可撤销）。旧路径不存在或目标路径已存在时拒绝。",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "原路径" },
        to: { type: "string", description: "新路径" },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_token",
    description:
      "删除一个设计 Token。仍被节点引用时默认拒绝；detach=true 会把引用冻结成当前取值的字面量再删除（视觉不变，可撤销）。",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Token 路径，如 color/primary" },
        detach: {
          type: "boolean",
          description: "仍有引用时是否把它们冻结为字面量；省略或 false 时有引用直接报错",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "create_page",
    description:
      "新建一个页面并返回 pageId。页面是根节点，不能嵌在其它节点里；省略 name 时按「页面 N」自动编号，省略 x/y 时放在最右侧页面之右。",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "页面名；省略自动编号" },
        x: { type: "number", description: "省略时放在最右侧页面之右" },
        y: { type: "number", description: "省略时与最上方页面对齐" },
        width: { type: "number", description: "默认 1440（若指定 groupId 且分组配置了 defaultPageSize 则优先用分组默认尺寸）" },
        height: { type: "number", description: "默认 1024" },
        groupId: { type: "string", description: "可选：把新建页面归入指定分组，并排在该分组最右侧" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_page_group",
    description:
      "创建一个页面分组（用于按版本如 v1.0.0、设备端如 iPad 等逻辑归组画板）。可选通过 pageIds 同时归入一批已有页面；一次调用 = 一个撤销步。",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "分组名称，如 v1.0.0 或 iPad；省略自动编号" },
        color: { type: "string", description: "可选标签色（CSS 颜色字符串）" },
        visible: { type: "boolean", description: "是否可见，默认 true；false 时组内页面不渲染也不参与命中" },
        locked: { type: "boolean", description: "是否锁定，默认 false；true 时禁止编辑组内页面（适合版本归档）" },
        defaultPageSize: {
          type: "object",
          description: "组内新建页面的默认尺寸，如 { width: 1024, height: 1366 }",
          properties: { width: { type: "number" }, height: { type: "number" } },
          required: ["width", "height"],
          additionalProperties: false,
        },
        pageIds: { type: "array", items: { type: "string" }, description: "可选：建组时一并归入的页面 id 列表" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_page_group",
    description:
      "修改页面分组的名称、标签色、显隐（visible）、锁定（locked）或默认画板尺寸（defaultPageSize）。",
    input_schema: {
      type: "object",
      properties: {
        groupId: { type: "string", description: "分组 id" },
        name: { type: "string", description: "新名称" },
        color: { type: ["string", "null"], description: "新标签色；传 null 或空串清除" },
        visible: { type: "boolean", description: "是否可见" },
        locked: { type: "boolean", description: "是否锁定" },
        defaultPageSize: {
          oneOf: [
            { type: "null" },
            {
              type: "object",
              properties: { width: { type: "number" }, height: { type: "number" } },
              required: ["width", "height"],
              additionalProperties: false,
            },
          ],
          description: "默认页面尺寸；传 null 清除",
        },
      },
      required: ["groupId"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_page_group",
    description:
      "删除页面分组：mode=ungroup（默认）仅解散分组并保留组内页面；mode=deletePages 连同组内页面一并删除。已锁定分组需先解锁。",
    input_schema: {
      type: "object",
      properties: {
        groupId: { type: "string", description: "分组 id" },
        mode: { type: "string", enum: ["ungroup", "deletePages"], description: "ungroup=仅解散（默认）；deletePages=连同页面删除" },
      },
      required: ["groupId"],
      additionalProperties: false,
    },
  },
  {
    name: "assign_pages_to_group",
    description:
      "将若干页面移入指定分组，或移出到未分组（groupId=null）。",
    input_schema: {
      type: "object",
      properties: {
        pageIds: { type: "array", items: { type: "string" }, minItems: 1, description: "页面 id 列表" },
        groupId: { type: ["string", "null"], description: "目标分组 id；传 null 移出到未分组" },
      },
      required: ["pageIds", "groupId"],
      additionalProperties: false,
    },
  },
  {
    name: "create_node",
    description:
      "在父节点下创建一个节点。kind 支持 frame/rect/ellipse/polygon/line/path/text/image/component/slot。component 是文档根节点（不接受 parentId；x/y 省略时自动排到画布上的组件区）；slot 必须位于主组件内并提供唯一名字。polygon 是参数化多边形，用 sides 指定边数（3–12，默认 3，3 即三角形），顶点由 width/height 包围盒推导。path 用 points 描述锚点（父容器坐标，手柄为相对锚点的偏移），闭合路径至少 3 个锚点、开放路径至少 2 个。image 用 image.data 传 base64（上限 5MB），不接受文件路径。颜色可引用 fillToken / strokeToken，也可直接给 fill / stroke 字面量（Token 优先）。数值属性可引用 fontSizeToken / lineHeightToken / letterSpacingToken / paragraphSpacingToken / strokeWidthToken / cornerRadiusTokens / layout.gapToken / layout.crossGapToken / layout.paddingTokens（与字面量同时存在时 Token 优先）。frame/component 默认开启自动布局（纵向、gap 10、padding 10）：容器要装 2 个以上子项时优先用 layout 表达结构，而不是逐个摆 x/y。",
    input_schema: {
      type: "object",
      properties: {
        parentId: { type: "string", description: "父节点 id；省略则建到当前页面" },
        ...NODE_ARGS,
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "create_nodes",
    description:
      "一次建一整棵子树（嵌套节点树）：适合生成卡片列表、表单、导航这类重复结构，比连续调 create_node 少几十次往返。nodes 每一项的字段与 create_node 完全一致，只多两处——id 必须由调用方生成且全文档唯一，children 表达层级（父子关系由嵌套位置决定，不要再给 parentId）。整棵树是一个事务：任一节点非法则全部回滚、不会留下半截；单次含子孙总数上限 500，超了就分批。children 里不能放 component / slot（主组件是文档根节点、插槽必须在主组件内，这两种仍用 create_node），组件实例仍用 create_instance。顶层可以放 component（等价于 create_node 不给 parentId）。容器优先给 layout（新建 frame/component 默认纵向、gap 10、padding 10），子项的 x/y 会被布局接管。撤销一次即可整树回退。",
    input_schema: {
      type: "object",
      // 递归结构必须自引用：定义放 $defs，引用写 #/$defs/Node。
      // 悬空的 "#/Node" 不是合法 JSON Schema，按 schema 校验/代码生成的客户端会直接报错。
      $defs: {
        Node: {
          type: "object",
          properties: {
            id: { type: "string", description: "节点 id：调用方生成，全文档唯一（含调用内重复）" },
            ...NODE_ARGS,
            children: { type: "array", items: { "$ref": "#/$defs/Node" } },
          },
          required: ["id", "kind"],
          additionalProperties: false,
        },
      },
      properties: {
        parentId: { type: "string", description: "父节点 id；省略则建到当前页面" },
        nodes: {
          type: "array",
          minItems: 1,
          maxItems: 500,
          description: "顶层节点数组；每项可带 children 继续往下嵌套（含子孙总数上限 500）",
          items: { "$ref": "#/$defs/Node" },
        },
      },
      required: ["nodes"],
      additionalProperties: false,
    },
  },
  {
    name: "create_instance",
    description:
      "插入一个组件实例，自动物化整棵子树。parentId 省略时放到当前页面；x/y 是相对父容器的坐标。",
    input_schema: {
      type: "object",
      properties: {
        componentId: { type: "string" },
        parentId: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        name: { type: "string" },
      },
      required: ["componentId"],
      additionalProperties: false,
    },
  },
  {
    name: "create_component_set",
    description:
      "把两个以上根级主组件组成组件集合（变体）。组件名必须是 Property=Value 形式（如 Size=M, Type=Primary），同名属性合并成枚举；返回 setId、组合映射与属性列表。",
    input_schema: {
      type: "object",
      properties: {
        componentIds: {
          type: "array",
          items: { type: "string" },
          minItems: 2,
          description: "要组成集合的根级主组件 id（2 个及以上）",
        },
      },
      required: ["componentIds"],
      additionalProperties: false,
    },
  },
  {
    name: "add_variant",
    description:
      "复制集合里的一个现有变体并写入新的属性组合，返回新组件 id。values 按属性 id 或名字给值；给了新值时会自动加入该属性。组合已存在则拒绝。",
    input_schema: {
      type: "object",
      properties: {
        setId: { type: "string" },
        sourceComponentId: { type: "string", description: "复制的源变体；省略取集合里的第一个" },
        values: {
          type: "object",
          description: "属性 id 或名字 → 值；缺省属性沿用源变体的值",
          additionalProperties: { type: "string" },
        },
      },
      required: ["setId", "values"],
      additionalProperties: false,
    },
  },
  {
    name: "define_property",
    description:
      "在组件母版的图层上创建组件属性。type=text 要求目标为文本图层，boolean 控制可见性，instance 控制嵌套实例替换成哪个组件。返回 propertyId。",
    input_schema: {
      type: "object",
      properties: {
        componentId: { type: "string" },
        targetNodeId: { type: "string" },
        type: { type: "string", enum: ["text", "boolean", "instance"] },
        name: { type: "string", description: "显示名；省略则用图层名" },
      },
      required: ["componentId", "targetNodeId", "type"],
      additionalProperties: false,
    },
  },
  {
    name: "set_instance_prop",
    description:
      "设置或清除实例的属性值。文本用字符串、布尔用 true/false、实例替换用组件 id；null 表示清除并回落到母版值。属性 id 命中组件集合的变体属性时等价于切换变体（值必须已存在，实例几何与同名覆盖保留）。",
    input_schema: {
      type: "object",
      properties: {
        instanceId: { type: "string" },
        propertyId: { type: "string" },
        value: { description: "字符串 / 布尔 / 组件 id；null 清除" },
      },
      required: ["instanceId", "propertyId", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "fill_slot",
    description:
      "把已有节点填入实例的具名插槽。首次填充会整体替换默认内容；节点保持世界坐标。",
    input_schema: {
      type: "object",
      properties: {
        instanceId: { type: "string" },
        slotName: { type: "string" },
        nodeIds: { type: "array", items: { type: "string" }, minItems: 1 },
      },
      required: ["instanceId", "slotName", "nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "swap_instance",
    description: "把实例替换成另一个组件；位置不变，同名已填充插槽内容保留。",
    input_schema: {
      type: "object",
      properties: { instanceId: { type: "string" }, componentId: { type: "string" } },
      required: ["instanceId", "componentId"],
      additionalProperties: false,
    },
  },
  {
    name: "detach_instance",
    description: "把实例脱离为普通画板，不再受母版影响。",
    input_schema: {
      type: "object",
      properties: { instanceId: { type: "string" } },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "update_node",
    description:
      "更新节点属性（含改名）。只传需要修改的字段，省略的字段保持不变；不要为了改一个属性先读取整份节点再整体回写。颜色可引用 fillToken / strokeToken，也可给 fill / stroke 字面量（Token 优先）。数值属性可引用 fontSizeToken / lineHeightToken / letterSpacingToken / paragraphSpacingToken / strokeWidthToken / cornerRadiusTokens / layout.gapToken / layout.crossGapToken / layout.paddingTokens；cornerRadiusTokens / paddingTokens 传 null 可解绑单个角/边。只传字面量（如 fontSize / gap / padding）会自动解绑对应 Token。polygon 可用 sides 改边数（3–12）。path 的锚点读写统一用 contours + fillRule（整体替换；坐标与 points 相同，都是父容器坐标）；points / closed 只对单轮廓路径生效，多轮廓路径上会拒绝。只改 width/height 时锚点会按比例缩放。图片节点可用 crop 改可见区域（原图像素坐标）、用 mask 标记为蒙版（遮罩同父级上方相邻兄弟）。给 frame/component 传 layout 可开启或调整自动布局；布局容器里子项的 x/y 由布局决定，需要自由位置时给该子项 layoutAbsolute:true。",
    input_schema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        name: { type: "string", description: "新名字；页面 / 图层 / 组件都可改" },
        text: { type: "string" },
        sides: { type: "number", description: "polygon 的边数，3–12" },
        closed: { type: "boolean" },
        contours: CONTOURS_SCHEMA,
        fillRule: FILL_RULE_SCHEMA,
        scrollDirection: {
          type: "string",
          enum: ["none", "vertical", "horizontal"],
          description: "页面在演示模式里的滚动方向（仅 page）；none = 不滚动",
        },
        crop: {
          type: "object",
          description: "图片的可见区域（原图像素坐标）；省略的字段保持原值",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          additionalProperties: false,
        },
        mask: { type: "boolean", description: "true = 作为蒙版，遮罩同父级上方相邻兄弟" },
        imageUrl: {
          type: "string",
          description: "把图片节点换成这个 http/https 链接（字节不进文件，按需抓取）；裁切会重置为整图",
        },
        backgroundImage: {
          type: "object",
          description: "页面背景图（仅 page）：给 data + mimeType，或直接给已有 assetId；fit 缺省 cover",
          properties: {
            data: { type: "string", description: "base64 图片字节（≤5MB）" },
            mimeType: { type: "string" },
            assetId: { type: "string", description: "已存在的图片资源 id" },
            fit: { type: "string", enum: ["cover", "contain", "tile"] },
          },
          additionalProperties: false,
        },
        points: {
          type: "array",
          minItems: 2,
          description: "path 的新锚点，父容器坐标；与 create_node 的 points 同构",
          items: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              inX: { type: "number" },
              inY: { type: "number" },
              outX: { type: "number" },
              outY: { type: "number" },
            },
            required: ["x", "y"],
            additionalProperties: false,
          },
        },
        ...NODE_SCHEMA,
        ...STYLE_SCHEMA,
      },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "move_node",
    description:
      "把节点换父级（等价画布上的拖动），世界坐标保持不变。目标是自动布局容器时默认进流（追加到末尾，可用 index 指定插入位），absolute=true 则落成绝对定位子项。主组件是文档根节点，不能移动父级；页面、实例子树内部同样拒绝。",
    input_schema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        parentId: { type: "string", description: "新的父节点（画板 / 分组 / 组件 / 实例 / 页面）" },
        index: { type: "number", description: "在 flow 里的插入位置；省略为末尾" },
        absolute: { type: "boolean", description: "true = 绝对定位（不进流）" },
      },
      required: ["nodeId", "parentId"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_node",
    description: "删除节点及其子树。",
    input_schema: {
      type: "object",
      properties: { nodeId: { type: "string" } },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "group_nodes",
    description:
      "把多个节点打成一个分组（Figma 语义：无填充、不裁剪、尺寸等于子节点并集，缩放组等于缩放子节点）。返回新分组 id。",
    input_schema: {
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, minItems: 1 },
        name: { type: "string", description: "分组名；省略时自动编号" },
      },
      required: ["nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "arrange_nodes",
    description:
      "排列一组节点：六种对齐（单选对父容器内容区、多选对选区包围盒）、两种等间距分布（至少 3 个）、四种层级调整。自动布局子项会被拒绝（位置由布局决定）。",
    input_schema: {
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, minItems: 1 },
        action: {
          type: "string",
          enum: [
            "align-left",
            "align-h-center",
            "align-right",
            "align-top",
            "align-v-center",
            "align-bottom",
            "distribute-h",
            "distribute-v",
            "bring-forward",
            "send-backward",
            "bring-to-front",
            "send-to-back",
          ],
        },
      },
      required: ["nodeIds", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "duplicate_node",
    description: "原地复制节点（含整棵子树，组件引用与覆盖一起重映射），返回新根节点 id 列表。",
    input_schema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        offsetX: { type: "number", description: "相对原件的水平偏移，默认 10" },
        offsetY: { type: "number", description: "相对原件的垂直偏移，默认 10" },
      },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "boolean_op",
    description:
      "对 2 个及以上同一父级的形状做布尔运算（union 并集 / subtract 差集 / intersect 交集 / exclude 排除），结果烘焙成一个普通 path（fillRule: evenodd），操作数只留在撤销栈里。支持 path / rect / ellipse / polygon / line，内部自动转轮廓，不需要先 convert_to_path。差集永远用最底层的图层作被减数；其余三种用最上层作样式、名字与图层位置的来源。组件实例内部的图层不支持（会在母版同步时丢失），跨父级、锁定、开放路径、空交集与超复杂度都会带错误码拒绝。返回 nodeId、styleFrom、anchorCount；操作数的填充 / 描边不一致时带 mergedStyles:true（结果只保留基准层的一种颜色）。",
    input_schema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["union", "subtract", "intersect", "exclude"] },
        nodeIds: { type: "array", items: { type: "string" }, minItems: 2 },
      },
      required: ["op", "nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "convert_to_path",
    description:
      "把形状原地转成可编辑的路径（rect 含圆角 / ellipse / polygon / line），节点 id、样式、父级与图层位置都不变；path 节点原样跳过。转完用 update_node 的 contours 改锚点。组件实例内部的图层不支持（会被母版同步覆盖）。",
    input_schema: {
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, minItems: 1 },
      },
      required: ["nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "import_font",
    description:
      "导入一份字体文件（字节内联，不收路径）：支持 ttf/otf/woff/woff2，单文件 ≤5MB。返回字族、字重与风格，之后用 fontFamily 引用。",
    input_schema: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "文件名（用于无法读取元数据时兜底命名）" },
        dataBase64: { type: "string", description: "字体文件的 base64" },
      },
      required: ["fileName", "dataBase64"],
      additionalProperties: false,
    },
  },
  {
    name: "inspect_layout",
    description:
      "读取页面或指定节点的布局数据：世界坐标几何、是否绝对定位、自动布局参数（方向/gap/padding/wrap）与 hug-fill 行为；布局对象会带 gapToken / crossGapToken / paddingTokens 引用，存在 Token 时 `resolved` 给出解析后的实际 gap / crossGap / padding。同时返回 `diagnostics`：对这一批节点跑与写工具同一套规则（ZERO_SIZE / TEXT_NO_FILL / TEXT_OVERFLOW / TOKEN_MISSING / TOKEN_TYPE / OUTSIDE_PARENT），描述的是当前状态。只读。",
    input_schema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "页面 id；省略时用当前活动页" },
        nodeIds: { type: "array", items: { type: "string" }, description: "只取这些节点（含子树）；省略则整页" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "export_as",
    description:
      "把页面或一组节点导出成数据返回给调用方：format=svg 给 SVG 源码，format=png 给 PNG data URL。不写剪贴板、不写文件。有 nodeIds 时导出选区（透明背景），否则导出整页（带页面背景、不含根级主组件）。含背景模糊的节点会被栅格化（拍平后背景模糊效果会丢失），名字出现在 rasterized 里。",
    input_schema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["png", "svg"], description: "必填：png=数据 URL，svg=源码字符串" },
        pageId: { type: "string", description: "页面 id；省略时用当前活动页" },
        nodeIds: { type: "array", items: { type: "string" }, description: "要导出的节点（透明背景）" },
        scale: { type: "number", enum: [1, 2, 4], description: "只对 png 有效，默认 2" },
        theme: {
          type: "string",
          enum: ["light", "dark"],
          description: "主题：省略即跟随画布当前生效主题（含编辑器预览）；画板自身的 themeMode 始终优先于它",
        },
      },
      required: ["format"],
      additionalProperties: false,
    },
  },
  {
    name: "import_svg",
    description:
      "把 SVG 源码导入页面成为可编辑节点：形状/路径/文本/线性与径向渐变会转成节点，symbol + use、a / switch 与嵌套 svg 按原变换展开，整份包在一个 frame 里（一个撤销步）。不读磁盘、不访问网络；滤镜/蒙版/pattern 等无法映射的元素按元素栅格化成图片（清单在 rasterized），script / foreignObject / iframe / 动画等直接丢弃（清单在 warnings）。只有非法 XML、缺少尺寸、没有可导入内容或超过 3000 节点 / 200 个栅格化元素时才整份失败。严格 Token 模式不约束导入内容。",
    input_schema: {
      type: "object",
      properties: {
        svg: { type: "string", description: "SVG 源码（≤5MB）" },
        pageId: { type: "string", description: "目标页面 id；省略时用当前活动页" },
        x: { type: "number", description: "页面坐标系里的落点 x；省略时居中" },
        y: { type: "number", description: "页面坐标系里的落点 y；省略时居中" },
      },
      required: ["svg"],
      additionalProperties: false,
    },
  },
  {
    name: "search_icons",
    description:
      "在内置的 Lucide 图标库里搜索（约 2000 个，24×24 线性图标，无需联网）。query 支持英文名、英文标签和常用中文别名（如「设置」「搜索」「返回」）；category 可按分类过滤。返回最多 100 个图标名，插入时用 insert_icon 并传 name。",
    readonly: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "关键词：英文图标名 / 标签 / 中文别名" },
        category: {
          type: "string",
          enum: [...ICON_CATEGORY_IDS],
          description: "可选分类过滤",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "返回数量上限，默认 40" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "insert_icon",
    description:
      "把一个 Lucide 图标插入文档：生成一个 24 网格的 frame + 一条描边路径（描边 2、默认颜色 #111827），可继续用 update_node 改颜色或绑 Token。给 parentId 时插进该容器（自动布局容器会排在末尾），否则插到 pageId 页面中心；x/y 是相对父容器的左上角坐标。不认识的图标名会报错，先用 search_icons 查。一次调用一个撤销步。",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Lucide 图标名，如 search / arrow-left / settings" },
        size: { type: "integer", minimum: 8, maximum: 256, description: "边长，默认 24" },
        pageId: { type: "string", description: "目标页面 id；省略时用当前活动页" },
        parentId: { type: "string", description: "父容器 id（frame / component）；省略时放到页面上" },
        x: { type: "number", description: "相对父容器左上角的 x；省略时居中" },
        y: { type: "number", description: "相对父容器左上角的 y；省略时居中" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "screenshot",
    description:
      "截取当前画布视口为 PNG（data URL），只包含设计稿本身（不含网格、选中框、参考线）。只在用户要求查看效果，或复杂布局/图片渲染确需视觉确认时调用一次；简单属性修改后不要为了自检再截图。可用 region 只截文档坐标下的某个范围，例如某个画板。看不出图片的客户端用 format=\"text\"：返回区域内节点的几何、解析后的填充/描边颜色、文字与同一套诊断（最多 200 个节点），region 省略时取当前页页面框。",
    readonly: true,
    input_schema: {
      type: "object",
      properties: {
        format: {
          type: "string",
          enum: ["image", "text"],
          description: "image=PNG（默认）；text=纯文本替代视图，给看不出图片的客户端",
        },
        region: {
          type: "object",
          description: "文档坐标下的矩形；省略则截整个视口",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        theme: {
          type: "string",
          enum: ["light", "dark"],
          description: "主题：省略即跟随画布当前生效主题（含编辑器预览）；text 视图逐节点按画板主题解析",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_files",
    description:
      "列出当前文档所在工作区内的文本文件（相对路径），以及本会话用户显式附加的文件名。自动忽略 .git / node_modules / 隐藏目录 / 构建产物，受深度与数量限制。只读。",
    readonly: true,
    agentOnly: true,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description:
      "读取工作区内的文本文件（UTF-8，仅支持文本扩展名，单文件上限 1MB），或读取用户附加的文本文件。path 为工作区相对路径，或附加文件名 / `@attached/<name>`。默认最多返回 500 行，可用 startLine / endLine 分段读取。返回 JSON：{ok,path,content,startLine,endLine,totalLines,truncated}。只读。",
    readonly: true,
    agentOnly: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区相对路径，或已附加文件名（@attached/<name>）" },
        startLine: { type: "number", description: "起始行（1 起，默认 1）" },
        endLine: { type: "number", description: "结束行（含，默认 startLine+499，单次最多 2000 行）" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description:
      "生成或更新当前文档同目录的 design.md（UI 设计规范文件）。只允许写 design.md，其他路径一律拒绝；写入前建议先 read_file 读取最新内容；整份覆盖、原子写、最大 1MB。未保存文档需先保存。",
    agentOnly: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "固定为 design.md（可省略 ./ 前缀）" },
        content: { type: "string", description: "完整 Markdown 内容" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "app_state",
    description:
      "当前工作台状态：活动标签（名称 / 绝对路径 / 脏标记 / 外部改动 / 活动页 / 选区摘要）、全部打开的标签与上限。每个文档类工具都必须带 tabId；获取当前活动标签 id 优先用 system prompt 中的 Active tab id，已提供时不必为了 tabId 调用本工具。tabId 必须等于当前活动标签：不一致时调用直接报错，agent 不能切换或关闭标签。活动标签是 Home 时，文档类工具会报错。",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

/**
 * 不需要 tabId 的工具：不作用于某一份文档的工具（app_info / app_state / search_icons），
 * 以及只给内置 Agent 的本地文件工具（list_files / read_file / write_file）。
 */
const TAB_FREE_TOOLS = new Set([
  "app_info",
  "app_state",
  "search_icons",
  "list_files",
  "read_file",
  "write_file",
]);

/**
 * 所有文档类工具的第一个参数：目标标签 id。
 *
 * 渲染层宿主在分派前校验它必须等于当前活动标签（ADR-0041）：用户切过标签后，
 * agent 拿着旧上下文继续写会被明确拒绝，而不是落到"碰巧是活动标签"的文档上。
 */
const TAB_ID_SCHEMA = {
  type: "string",
  description:
    "目标标签 id；system prompt 已给出 Active tab id 时直接使用，不必为此额外调用 app_state。必须等于当前活动标签：不一致时调用直接报错，工具不会替你切换标签。",
};

/**
 * `tabId` 统一在这里注入，而不是在 30 多个 schema 里各写一遍：
 * MCP `tools/list` 与 OpenAI 兼容导出都从这份数组派生，改一处两边同步。
 */
export const tools: ToolDefinition[] = rawTools.map((tool) => {
  if (TAB_FREE_TOOLS.has(tool.name)) return tool;
  const schema = tool.input_schema;
  const properties = (schema.properties as Record<string, unknown> | undefined) ?? {};
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return {
    ...tool,
    // tabId 放首位：参数被折叠时最显眼，agent 也不容易漏
    input_schema: {
      ...schema,
      properties: { tabId: TAB_ID_SCHEMA, ...properties },
      required: ["tabId", ...required],
    },
  };
});

/** 作用于某一份文档的工具：Home 上不可用，调用必须带 tabId。 */
const TAB_REQUIRED_TOOLS: ReadonlySet<string> = new Set(
  tools.filter((tool) => !TAB_FREE_TOOLS.has(tool.name)).map((tool) => tool.name),
);

/**
 * 这个工具是否作用于某一份文档（Home 上拒绝、调用必须带 `tabId`）。
 *
 * 未知工具返回 false：让执行器照旧报「未知工具」，不要抢在参数校验之前。
 */
export function requiresTabId(name: string): boolean {
  return TAB_REQUIRED_TOOLS.has(name);
}
