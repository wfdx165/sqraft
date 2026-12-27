import { describe, expect, it } from "vitest";
import {
  createEmptyDoc,
  createNode,
  type DocNode,
  type DocState,
  type NodeType,
  type VectorPath,
} from "@sqraft/core";
import {
  mapFontStack,
  planPptxEditable,
  summarizePptxPlan,
  type PptxShapeOp,
  type PptxTextOp,
} from "./pptx-editable-plan";

const EMU_PER_PX_SCALE = 12192000 / 1440; // 1440×810 页面铺满 16:9 画布
const measure = (text: string): number => [...text].length * 10;

function docWithPage(width = 1440, height = 810, x = 0, y = 0) {
  const doc = createEmptyDoc();
  const page = createNode("page", { name: "P1", x, y, width, height });
  doc.nodes[page.id] = page;
  doc.rootIds.push(page.id);
  return { doc, page };
}

function add(
  doc: DocState,
  parent: DocNode,
  type: NodeType,
  patch: Partial<DocNode> = {},
): DocNode {
  const node = createNode(type, { name: patch.name ?? `${type}-${Object.keys(doc.nodes).length}`, ...patch, parentId: parent.id });
  doc.nodes[node.id] = node;
  parent.children.push(node.id);
  return node;
}

function plan(doc: DocState, pageIds: string[], extra: Partial<Parameters<typeof planPptxEditable>[0]> = {}) {
  return planPptxEditable({
    doc,
    pageIds,
    ratio: "16:9",
    measure,
    ...extra,
  });
}

function shapeOps(ops: ReturnType<typeof plan>["pages"][number]["ops"]): PptxShapeOp[] {
  return ops.filter((op): op is PptxShapeOp => op.kind === "shape");
}

describe("PPT 可编辑规划器：坐标与取景", () => {
  it("1440×810 页面铺满 16:9，按 contain 比例换算 EMU", () => {
    const { doc, page } = docWithPage();
    const rect = add(doc, page, "rect", {
      x: 100,
      y: 50,
      width: 200,
      height: 100,
      style: { fill: { value: "#ff0000" } },
    });
    const result = plan(doc, [page.id]);
    const ops = shapeOps(result.pages[0]!.ops);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      nodeId: rect.id,
      shape: "rect",
      rotation: 0,
      opacity: 1,
      fill: { type: "solid", color: "#ff0000" },
    });
    expect(ops[0]!.rect.x).toBe(Math.round(100 * EMU_PER_PX_SCALE));
    expect(ops[0]!.rect.y).toBe(Math.round(50 * EMU_PER_PX_SCALE));
    expect(ops[0]!.rect.width).toBe(Math.round(200 * EMU_PER_PX_SCALE));
    expect(ops[0]!.rect.height).toBe(Math.round(100 * EMU_PER_PX_SCALE));
    expect(result.pages[0]!.scale).toBeCloseTo(EMU_PER_PX_SCALE, 6);
  });

  it("页面在画布上的偏移不计入输出（坐标相对页面）", () => {
    const { doc, page } = docWithPage(1440, 810, 300, 200);
    add(doc, page, "rect", { x: 100, y: 50, width: 40, height: 20, style: { fill: { value: "#123456" } } });
    const ops = shapeOps(plan(doc, [page.id]).pages[0]!.ops);
    expect(ops[0]!.rect.x).toBe(Math.round(100 * EMU_PER_PX_SCALE));
    expect(ops[0]!.rect.y).toBe(Math.round(50 * EMU_PER_PX_SCALE));
  });

  it("比例不一致时 contain 居中，节点位置跟随偏移", () => {
    const { doc, page } = docWithPage(1000, 1000);
    add(doc, page, "rect", { x: 0, y: 0, width: 500, height: 500, style: { fill: { value: "#000000" } } });
    const result = plan(doc, [page.id]);
    const pagePlan = result.pages[0]!;
    expect(pagePlan.contain).toEqual({ x: 2667000, y: 0, width: 6858000, height: 6858000 });
    const scale = 6858000 / 1000;
    const op = shapeOps(pagePlan.ops)[0]!;
    expect(op.rect.x).toBe(Math.round(2667000));
    expect(op.rect.width).toBe(Math.round(500 * scale));
    expect(scale).toBeCloseTo(pagePlan.scale, 8);
  });

  it("旋转逐层合成到元素中心（全部摊平）", () => {
    const { doc, page } = docWithPage();
    const frame = add(doc, page, "frame", { x: 100, y: 100, width: 200, height: 100, rotation: 90 });
    add(doc, frame, "rect", { x: 0, y: 0, width: 20, height: 10, style: { fill: { value: "#ff0000" } } });
    const ops = shapeOps(plan(doc, [page.id]).pages[0]!.ops);
    const child = ops.find((op) => op.shape === "rect")!;
    expect(child.rotation).toBe(90);
    // 子节点中心 (110,105) 绕画板中心 (200,150) 旋转 90° → (245,60)
    const centerX = 245 * EMU_PER_PX_SCALE;
    const centerY = 60 * EMU_PER_PX_SCALE;
    expect(child.rect.x).toBe(Math.round(centerX - (20 * EMU_PER_PX_SCALE) / 2));
    expect(child.rect.y).toBe(Math.round(centerY - (10 * EMU_PER_PX_SCALE) / 2));
  });

  it("完全落在页面外的节点跳过", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", { x: 2000, y: 0, width: 50, height: 50, style: { fill: { value: "#ff0000" } } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops).toHaveLength(0);
    expect(result.fallbacks).toHaveLength(0);
  });

  it("页面尺寸混合时 follow 抛错", () => {
    const doc = createEmptyDoc();
    const a = createNode("page", { name: "A", width: 1440, height: 810 });
    const b = createNode("page", { name: "B", width: 1000, height: 1000 });
    doc.nodes[a.id] = a;
    doc.nodes[b.id] = b;
    doc.rootIds.push(a.id, b.id);
    expect(() => plan(doc, [a.id, b.id], { ratio: "follow" })).toThrow();
  });
});

describe("PPT 可编辑规划器：形状、渐变与效果", () => {
  it("矩形、圆角、描边、椭圆、直线原生", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", {
      x: 10,
      y: 10,
      width: 100,
      height: 60,
      style: {
        fill: { value: "#ffffff" },
        stroke: { value: "#000000" },
        strokeWidth: 2,
        cornerRadius: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
      },
    });
    add(doc, page, "ellipse", { x: 10, y: 100, width: 40, height: 40, style: { fill: { value: "#00ff00" } } });
    add(doc, page, "line", { x: 10, y: 200, width: 60, height: 30, style: { stroke: { value: "#0000ff" }, strokeWidth: 3 } });
    const ops = shapeOps(plan(doc, [page.id]).pages[0]!.ops);
    expect(ops.map((op) => op.shape)).toEqual(["rect", "ellipse", "line"]);
    expect(ops[0]!.stroke).toEqual({ paint: { type: "solid", color: "#000000" }, widthPx: 2 });
    expect(ops[0]!.cornerRadius).toEqual({ topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 });
    expect(ops[2]!.lineEndpoints).toBeDefined();
  });

  it("线性 / 径向渐变原生，角向 / 菱形渐变整节点栅格降级", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: {
        fill: {
          type: "linear",
          from: { x: 0, y: 0 },
          to: { x: 1, y: 1 },
          stops: [
            { offset: 0, color: { value: "#ff0000" } },
            { offset: 1, color: { value: "#0000ff" } },
          ],
        },
      },
    });
    add(doc, page, "rect", {
      x: 150,
      y: 0,
      width: 100,
      height: 100,
      style: {
        fill: {
          type: "radial",
          from: { x: 0.5, y: 0.5 },
          to: { x: 1, y: 1 },
          stops: [
            { offset: 0, color: { value: "#ffffff" } },
            { offset: 1, color: { value: "#000000" } },
          ],
        },
      },
    });
    const angular = add(doc, page, "rect", {
      x: 300,
      y: 0,
      width: 100,
      height: 100,
      style: {
        fill: {
          type: "angular",
          from: { x: 0.5, y: 0.5 },
          to: { x: 1, y: 0.5 },
          stops: [
            { offset: 0, color: { value: "#ff0000" } },
            { offset: 1, color: { value: "#00ff00" } },
          ],
        },
      },
    });
    const result = plan(doc, [page.id]);
    const ops = result.pages[0]!.ops;
    expect(ops.filter((op) => op.kind === "shape")).toHaveLength(2);
    const raster = ops.find((op) => op.kind === "raster")!;
    expect(raster).toMatchObject({ nodeId: angular.id, reason: "gradient-unsupported" });
    expect(result.fallbacks).toEqual([
      expect.objectContaining({ nodeId: angular.id, reason: "gradient-unsupported", rasterized: true }),
    ]);
  });

  it("多边形按 polygonPoints 生成 custGeom；star 与画布一致按矩形绘制", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "polygon", { x: 0, y: 0, width: 100, height: 100, sides: 5, style: { fill: { value: "#000000" } } });
    add(doc, page, "star", { x: 200, y: 0, width: 100, height: 100, style: { fill: { value: "#000000" } } });
    const ops = shapeOps(plan(doc, [page.id]).pages[0]!.ops);
    expect(ops[0]!.shape).toBe("path");
    expect(ops[0]!.contours?.[0]?.anchors).toHaveLength(5);
    expect(ops[0]!.contours?.[0]?.closed).toBe(true);
    expect(ops[1]!.shape).toBe("rect");
  });

  it("line 带空 / 无效 vector 轮廓时不发射原生 path，也不进降级清单", () => {
    const { doc, page } = docWithPage();
    const emptyVector: VectorPath = {
      fillRule: "nonzero",
      contours: [{ closed: false, anchors: [{ x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 0 }] }],
    };
    add(doc, page, "line", { x: 0, y: 0, width: 50, height: 50, vector: emptyVector, style: { stroke: { value: "#000000" } } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops).toEqual([]);
    expect(result.fallbacks).toEqual([]);
  });

  it("多轮廓 evenodd path 降级为 path-unsupported", () => {
    const { doc, page } = docWithPage();
    const vector: VectorPath = {
      fillRule: "evenodd",
      contours: [
        { closed: true, anchors: [{ x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 0 }, { x: 10, y: 0, inX: 0, inY: 0, outX: 0, outY: 0 }, { x: 10, y: 10, inX: 0, inY: 0, outX: 0, outY: 0 }] },
        { closed: true, anchors: [{ x: 2, y: 2, inX: 0, inY: 0, outX: 0, outY: 0 }, { x: 5, y: 2, inX: 0, inY: 0, outX: 0, outY: 0 }, { x: 5, y: 5, inX: 0, inY: 0, outX: 0, outY: 0 }] },
      ],
    };
    const path = add(doc, page, "path", { x: 0, y: 0, width: 10, height: 10, vector, style: { fill: { value: "#000000" } } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops[0]).toMatchObject({ kind: "raster", nodeId: path.id, reason: "path-unsupported" });
  });

  it("叶子单外投影（spread=0）原生；带 spread、多投影、内阴影、模糊整棵降级", () => {
    const { doc, page } = docWithPage();
    const shadow = { type: "drop-shadow" as const, visible: true, x: 0, y: 4, blur: 8, spread: 0, color: { value: "#00000080" } };
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#ffffff" }, effects: [shadow] } });
    const spread = add(doc, page, "rect", {
      x: 100,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [{ ...shadow, spread: 4 }] },
    });
    const inner = add(doc, page, "rect", {
      x: 200,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [{ type: "inner-shadow", visible: true, x: 0, y: 2, blur: 4, spread: 0, color: { value: "#000000" } }] },
    });
    const blur = add(doc, page, "rect", {
      x: 300,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [{ type: "layer-blur", visible: true, radius: 6 }] },
    });
    const multi = add(doc, page, "rect", {
      x: 400,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [shadow, shadow] },
    });
    const result = plan(doc, [page.id]);
    const shapes = shapeOps(result.pages[0]!.ops);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.shadow).toMatchObject({ x: 0, y: 4, blur: 8, spread: 0, color: "#00000080" });
    expect(result.fallbacks.map((entry) => [entry.nodeId, entry.reason])).toEqual([
      [spread.id, "effect"],
      [inner.id, "inner-shadow"],
      [blur.id, "blur"],
      [multi.id, "effect"],
    ]);
  });

  it("容器带可见子节点时，外投影作用于整棵子树 → 整棵栅格降级", () => {
    const { doc, page } = docWithPage();
    const frame = add(doc, page, "frame", {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: {
        fill: { value: "#ffffff" },
        effects: [{ type: "drop-shadow", visible: true, x: 0, y: 4, blur: 8, spread: 0, color: { value: "#000000" } }],
      },
    });
    add(doc, frame, "rect", { x: 10, y: 10, width: 20, height: 20, style: { fill: { value: "#ff0000" } } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops).toHaveLength(1);
    expect(result.pages[0]!.ops[0]).toMatchObject({ kind: "raster", nodeId: frame.id, reason: "effect" });
  });

  it("容器不透明度 <1 且有子节点整棵降级；无可见子节点时叶子透明度原生", () => {
    const { doc, page } = docWithPage();
    const group = add(doc, page, "group", { x: 0, y: 0, width: 100, height: 100, opacity: 0.8 });
    add(doc, group, "rect", { x: 0, y: 0, width: 20, height: 20, style: { fill: { value: "#ff0000" } } });
    const single = add(doc, page, "rect", {
      x: 200,
      y: 0,
      width: 20,
      height: 20,
      opacity: 0.5,
      style: { fill: { value: "#00ff00" } },
    });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops.map((op) => op.kind)).toEqual(["raster", "shape"]);
    expect(result.pages[0]!.ops[0]).toMatchObject({ kind: "raster", nodeId: group.id, reason: "opacity-container" });
    expect(result.pages[0]!.ops[1]).toMatchObject({ kind: "shape", nodeId: single.id, opacity: 0.5 });
  });

  it("圆角裁切：子节点越界降级；都在内部正常摊平", () => {
    const { doc, page } = docWithPage();
    const outside = add(doc, page, "frame", {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: { cornerRadius: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } },
    });
    add(doc, outside, "rect", { x: 0, y: 0, width: 10, height: 10, style: { fill: { value: "#ff0000" } } });

    const inside = add(doc, page, "frame", {
      x: 200,
      y: 0,
      width: 100,
      height: 100,
      style: { cornerRadius: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } },
    });
    add(doc, inside, "rect", { x: 30, y: 30, width: 10, height: 10, style: { fill: { value: "#00ff00" } } });

    const over = add(doc, page, "frame", { x: 400, y: 0, width: 100, height: 100 });
    add(doc, over, "rect", { x: 90, y: 90, width: 30, height: 30, style: { fill: { value: "#0000ff" } } });

    const result = plan(doc, [page.id]);
    expect(result.fallbacks.map((entry) => [entry.nodeId, entry.reason])).toEqual([
      [outside.id, "clip-overflow"],
      [over.id, "clip-overflow"],
    ]);
    // 只有 inside 的子节点是原生形状
    const shapes = shapeOps(result.pages[0]!.ops);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.nodeId).toBe(inside.children[0]);
  });
});

describe("PPT 可编辑规划器：文字", () => {
  it("auto-width 单行不写换行、用 wrap=none；默认字体栈拆 latin/ea；行高 / 字距 / 样式", () => {
    const { doc, page } = docWithPage();
    const text = add(doc, page, "text", {
      x: 10,
      y: 10,
      width: 200,
      height: 60,
      text: "Hello 世界",
      textAutoResize: "auto-width",
      style: {
        fontFamily: "'Geist Variable', 'PingFang SC', sans-serif",
        fontSize: 20,
        fontWeight: 700,
        fontStyle: "italic",
        textAlign: "center",
        textVerticalAlign: "middle",
        textDecoration: "underline",
        letterSpacing: 2,
        lineHeightUnit: "percent",
        lineHeight: 150,
        paragraphSpacing: 6,
        fill: { value: "#112233" },
      },
    });
    const ops = plan(doc, [page.id]).pages[0]!.ops.filter((op): op is PptxTextOp => op.kind === "text");
    expect(ops).toHaveLength(1);
    const style = ops[0]!.style;
    expect(ops[0]!.paragraphs).toEqual([{ lines: ["Hello 世界"] }]);
    expect(style).toMatchObject({
      fontFamily: "Geist Variable",
      eaFontFamily: "PingFang SC",
      fontSizePx: 20,
      fontWeight: 700,
      italic: true,
      underline: true,
      strikethrough: false,
      align: "center",
      verticalAlign: "middle",
      wrap: "none",
      lineHeightPx: 30,
      letterSpacingPx: 2,
      paragraphSpacingPx: 6,
      fill: { type: "solid", color: "#112233" },
    });
    expect(ops[0]!.nodeId).toBe(text.id);
  });

  it("需要换行时按 Sqraft 度量写显式换行（段落内多行）", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", {
      x: 0,
      y: 0,
      width: 80,
      height: 120,
      text: "hello world foo bar",
      textAutoResize: "auto-height",
      style: { fontSize: 16 },
    });
    const op = plan(doc, [page.id]).pages[0]!.ops.find((item): item is PptxTextOp => item.kind === "text")!;
    expect(op.style.wrap).toBe("square");
    expect(op.paragraphs).toHaveLength(1);
    expect(op.paragraphs[0]!.lines.length).toBeGreaterThan(1);
    expect(op.truncated).toBe(false);
  });

  it("truncate 只写可见行 + 省略号并记入降级清单（不栅格化）", () => {
    const { doc, page } = docWithPage();
    const text = add(doc, page, "text", {
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      text: "line1\nline2\nline3",
      textAutoResize: "fixed",
      truncate: true,
      style: { fontSize: 20 },
    });
    const result = plan(doc, [page.id]);
    const op = result.pages[0]!.ops.find((item): item is PptxTextOp => item.kind === "text")!;
    expect(op.truncated).toBe(true);
    expect(op.paragraphs).toHaveLength(1);
    expect(op.paragraphs[0]!.lines[0]).toMatch(/…$/);
    expect(result.pages[0]!.ops.some((item) => item.kind === "raster")).toBe(false);
    expect(result.fallbacks).toEqual([
      expect.objectContaining({ nodeId: text.id, reason: "text-truncated", rasterized: false }),
    ]);
  });

  it("项目符号 / 编号写入段落 marker；textCase 生效", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", {
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      text: "a\nb",
      listType: "numbered",
      style: { textCase: "upper" },
    });
    const op = plan(doc, [page.id]).pages[0]!.ops.find((item): item is PptxTextOp => item.kind === "text")!;
    expect(op.paragraphs.map((paragraph) => paragraph.marker)).toEqual(["1.", "2."]);
    expect(op.paragraphs.map((paragraph) => paragraph.lines[0])).toEqual(["A", "B"]);
  });
});

describe("PPT 可编辑规划器：图片、背景与蒙版", () => {
  it("图片裁切 / 圆角 / 链接图字段透传；无 ref 时降级", () => {
    const { doc, page } = docWithPage();
    const image = add(doc, page, "image", {
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      image: {
        assetId: "a1",
        naturalWidth: 400,
        naturalHeight: 200,
        crop: { x: 10, y: 20, width: 200, height: 100 },
      },
      style: { cornerRadius: { topLeft: 6, topRight: 6, bottomRight: 6, bottomLeft: 6 } },
    });
    add(doc, page, "image", {
      x: 200,
      y: 0,
      width: 50,
      height: 50,
      image: { sourceUrl: "https://example.com/a.png", naturalWidth: 100, naturalHeight: 100 },
    });
    const broken = add(doc, page, "image", { x: 300, y: 0, width: 50, height: 50 });
    const result = plan(doc, [page.id]);
    const images = result.pages[0]!.ops.filter((op) => op.kind === "image");
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({
      nodeId: image.id,
      assetId: "a1",
      naturalWidth: 400,
      naturalHeight: 200,
      cropPx: { x: 10, y: 20, width: 200, height: 100 },
      cornerRadius: { topLeft: 6, topRight: 6, bottomRight: 6, bottomLeft: 6 },
    });
    expect(images[1]).toMatchObject({ sourceUrl: "https://example.com/a.png" });
    expect(result.fallbacks).toEqual([expect.objectContaining({ nodeId: broken.id, reason: "other" })]);
  });

  it("页面背景：缺省白、纯色、线性渐变为原生 bg；角向渐变与背景图为置底栅格", () => {
    const { doc, page } = docWithPage();
    expect(plan(doc, [page.id]).pages[0]!.background).toEqual({ kind: "solid", color: "#ffffff" });

    page.style.fill = { value: "#102030" };
    expect(plan(doc, [page.id]).pages[0]!.background).toEqual({ kind: "solid", color: "#102030" });

    page.style.fill = {
      type: "linear",
      from: { x: 0, y: 0 },
      to: { x: 1, y: 0 },
      stops: [
        { offset: 0, color: { value: "#000000" } },
        { offset: 1, color: { value: "#ffffff" } },
      ],
    };
    expect(plan(doc, [page.id]).pages[0]!.background.kind).toBe("gradient");

    page.style.fill = {
      type: "diamond",
      from: { x: 0.5, y: 0.5 },
      to: { x: 1, y: 1 },
      stops: [
        { offset: 0, color: { value: "#000000" } },
        { offset: 1, color: { value: "#ffffff" } },
      ],
    };
    expect(plan(doc, [page.id]).pages[0]!.background).toMatchObject({
      kind: "raster",
      pageId: page.id,
      boundsPx: { x: 0, y: 0, width: 1440, height: 810 },
    });

    page.style.fill = { value: "#ffffff" };
    page.backgroundImage = { assetId: "bg", fit: "cover" };
    expect(plan(doc, [page.id]).pages[0]!.background.kind).toBe("raster");
  });

  it("蒙版与目标合并为一张栅格图，后续兄弟保持原生", () => {
    const { doc, page } = docWithPage();
    const mask = add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, isMask: true, style: { fill: { value: "#000000" } } });
    const target = add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#ff0000" } } });
    const after = add(doc, page, "rect", { x: 100, y: 0, width: 50, height: 50, style: { fill: { value: "#00ff00" } } });
    const result = plan(doc, [page.id]);
    const ops = result.pages[0]!.ops;
    expect(ops.map((op) => op.kind)).toEqual(["raster", "shape"]);
    expect(ops[0]).toMatchObject({
      kind: "raster",
      nodeId: target.id,
      reason: "mask",
      maskId: mask.id,
      targetId: target.id,
    });
    expect(ops[1]).toMatchObject({ kind: "shape", nodeId: after.id });
    expect(result.fallbacks).toEqual([
      expect.objectContaining({ nodeId: target.id, reason: "mask", rasterized: true }),
    ]);
  });

  it("隐藏蒙版时与画布一致：蒙版与目标都不输出", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, isMask: true, visible: false });
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#ff0000" } } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops).toHaveLength(0);
    expect(result.fallbacks).toHaveLength(0);
  });
});

describe("PPT 可编辑规划器：字体与主题", () => {
  it("字体栈拆分：跳过通用族，取首个 CJK 族作 ea", () => {
    expect(mapFontStack("'Geist Variable', 'PingFang SC', sans-serif")).toEqual({
      latin: "Geist Variable",
      ea: "PingFang SC",
    });
    expect(mapFontStack("Arial, sans-serif")).toEqual({ latin: "Arial", ea: "Arial" });
    expect(mapFontStack(undefined).latin).toBe("Geist Variable");
  });

  it("默认字体未嵌入时回退清单含 Geist Variable 而非白名单内的 PingFang SC；开启嵌入时列候选来源", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", { x: 0, y: 0, width: 100, height: 30, text: "Hi", style: { fontSize: 20 } });
    add(doc, page, "text", { x: 0, y: 40, width: 100, height: 30, text: "Hello", style: { fontSize: 20 } });
    const off = plan(doc, [page.id]);
    expect(off.fonts.used).toEqual([
      { family: "Geist Variable", weight: 400, italic: false },
      { family: "PingFang SC", weight: 400, italic: false },
    ]);
    expect(off.fonts.toEmbed).toEqual([]);
    expect(off.fonts.fallbackFamilies).toEqual(["Geist Variable"]);

    const on = plan(doc, [page.id], { embedFonts: true });
    expect(on.fonts.fallbackFamilies).toEqual([]);
    expect(on.fonts.toEmbed).toEqual([
      { family: "Geist Variable", weight: 400, italic: false, source: "geist" },
      { family: "PingFang SC", weight: 400, italic: false, source: "system" },
    ]);
  });

  it("文档内嵌字体优先标为 doc 来源", () => {
    const { doc, page } = docWithPage();
    doc.fonts = [{ assetId: "f1", family: "Acme Sans", weight: 400, style: "normal", mime: "font/ttf" }];
    add(doc, page, "text", {
      x: 0,
      y: 0,
      width: 100,
      height: 30,
      text: "Hello",
      style: { fontFamily: "'Acme Sans', sans-serif", fontSize: 20 },
    });
    const on = plan(doc, [page.id], { embedFonts: true });
    expect(on.fonts.toEmbed).toEqual([
      { family: "Acme Sans", weight: 400, italic: false, source: "doc" },
    ]);
  });

  it("颜色 Token 按主题解析，数值 Token 解析后进入样式", () => {
    const { doc, page } = docWithPage();
    doc.tokens["color/primary"] = { type: "color", values: { light: "#ff0000", dark: "#0000ff" } };
    doc.tokens["number/big"] = { type: "number", values: { light: 32 } };
    add(doc, page, "rect", {
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { token: "color/primary" } },
    });
    add(doc, page, "text", {
      x: 0,
      y: 60,
      width: 100,
      height: 40,
      text: "Hi",
      style: { fontSizeToken: "number/big", fontSize: 12 },
    });
    const result = plan(doc, [page.id], { theme: "dark" });
    expect(shapeOps(result.pages[0]!.ops)[0]!.fill).toEqual({ type: "solid", color: "#0000ff" });
    const text = result.pages[0]!.ops.find((op): op is PptxTextOp => op.kind === "text")!;
    expect(text.style.fontSizePx).toBe(32);
  });
});

describe("PPT 可编辑规划器：汇总与整棵子树降级", () => {
  it("降级节点整棵子树不再展开原生元素", () => {
    const { doc, page } = docWithPage();
    const frame = add(doc, page, "frame", { x: 0, y: 0, width: 200, height: 100, opacity: 0.5 });
    add(doc, frame, "text", { x: 10, y: 10, width: 100, height: 30, text: "Hi", style: { fontSize: 20 } });
    const result = plan(doc, [page.id]);
    expect(result.pages[0]!.ops).toHaveLength(1);
    expect(result.pages[0]!.ops[0]).toMatchObject({ kind: "raster", nodeId: frame.id, reason: "opacity-container" });
    // 降级文本不参与字体统计
    expect(result.fonts.used).toEqual([]);
  });

  it("summarizePptxPlan 统计原生 / 栅格 / 清单 / 字体回退", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#fff" } } });
    add(doc, page, "rect", {
      x: 100,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#fff" }, effects: [{ type: "layer-blur", visible: true, radius: 4 }] },
    });
    add(doc, page, "text", {
      x: 0,
      y: 60,
      width: 100,
      height: 40,
      text: "line1\nline2\nline3",
      textAutoResize: "fixed",
      truncate: true,
      style: { fontSize: 20 },
    });
    const summary = summarizePptxPlan(plan(doc, [page.id]));
    expect(summary.nativeCount).toBe(2);
    expect(summary.rasterCount).toBe(1);
    expect(summary.fallbackEntries.map((entry) => entry.reason)).toEqual(["blur", "text-truncated"]);
    expect(summary.fontFallbackFamilies).toEqual(["Geist Variable"]);
    expect(summary.toEmbed).toEqual([]);
  });
});
