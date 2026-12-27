import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { createEmptyDoc, createNode, type DocNode, type DocState, type NodeType } from "@sqraft/core";
import { SLIDE_16_9 } from "./pptx-export";
import { planPptxEditable, type PptxEditablePlan } from "./pptx-editable-plan";
import {
  buildEditablePptx,
  buildEditablePptxFromPlan,
  escapeXml,
  parseCssColor,
  type PptxMediaFile,
} from "./pptx-native-xml";

const PNG: PptxMediaFile = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), ext: "png" };
const measure = (text: string): number => [...text].length * 10;

function docWithPage(width = 1440, height = 810) {
  const doc = createEmptyDoc();
  const page = createNode("page", { name: "P1", width, height });
  doc.nodes[page.id] = page;
  doc.rootIds.push(page.id);
  return { doc, page };
}

function add(doc: DocState, parent: DocNode, type: NodeType, patch: Partial<DocNode> = {}): DocNode {
  const node = createNode(type, { name: patch.name ?? type, ...patch, parentId: parent.id });
  doc.nodes[node.id] = node;
  parent.children.push(node.id);
  return node;
}

function planOf(doc: DocState, pageId: string): PptxEditablePlan {
  return planPptxEditable({
    doc,
    pageIds: [pageId],
    ratio: "16:9",
    measure,
  });
}

function xmlOf(bytes: Uint8Array, path: string): string {
  const entries = unzipSync(bytes);
  return strFromU8(entries[path]!);
}

function relsOf(entries: Record<string, Uint8Array>, path: string): { id: string; target: string; type: string }[] {
  const xml = strFromU8(entries[path]!);
  return [...xml.matchAll(/<Relationship([^>]*)\/>/g)].map((match) => {
    const attrs = match[1]!;
    const pick = (name: string): string => new RegExp(`${name}="([^"]+)"`).exec(attrs)?.[1] ?? "";
    return { id: pick("Id"), target: pick("Target"), type: pick("Type") };
  });
}

function resolveRel(relPath: string, target: string): string {
  const sourceDir = relPath.replace(/\/_rels\/[^/]+\.rels$/, "");
  const parts = sourceDir.split("/").filter(Boolean);
  for (const segment of target.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

describe("原生 PPTX 构造器：基础包与形状", () => {
  it("生成必需条目、媒体关系闭合、内容类型声明", () => {
    const { doc, page } = docWithPage();
    const rect = add(doc, page, "rect", { x: 100, y: 50, width: 200, height: 100, style: { fill: { value: "#ff0000" } } });
    const image = add(doc, page, "image", {
      x: 400,
      y: 50,
      width: 200,
      height: 100,
      image: { assetId: "a1", naturalWidth: 400, naturalHeight: 200 },
    });
    const plan = planOf(doc, page.id);
    const bytes = buildEditablePptx(
      [{ plan: plan.pages[0]!, media: { byNode: { [image.id]: PNG } } }],
      SLIDE_16_9,
    );
    const entries = unzipSync(bytes);
    const names = Object.keys(entries).sort();
    for (const required of [
      "[Content_Types].xml",
      "_rels/.rels",
      "ppt/presentation.xml",
      "ppt/_rels/presentation.xml.rels",
      "ppt/slides/slide1.xml",
      "ppt/slides/_rels/slide1.xml.rels",
      "ppt/slideMasters/slideMaster1.xml",
      "ppt/slideLayouts/slideLayout1.xml",
      "ppt/theme/theme1.xml",
      "ppt/media/image1.png",
    ]) {
      expect(names).toContain(required);
    }
    const types = strFromU8(entries["[Content_Types].xml"]!);
    expect(types).toContain('<Default Extension="png" ContentType="image/png"/>');
    expect(types).toContain("/ppt/slides/slide1.xml");
    const slideRelsPath = "ppt/slides/_rels/slide1.xml.rels";
    const slideRels = relsOf(entries, slideRelsPath);
    expect(slideRels.map((rel) => rel.id)).toEqual(["rId1", "rId2"]);
    for (const rel of slideRels) {
      expect(names).toContain(resolveRel(slideRelsPath, rel.target));
    }
    const presRelsPath = "ppt/_rels/presentation.xml.rels";
    for (const rel of relsOf(entries, presRelsPath)) {
      expect(names).toContain(resolveRel(presRelsPath, rel.target));
    }
    const slideXml = strFromU8(entries["ppt/slides/slide1.xml"]!);
    expect(slideXml).toContain('val="FF0000"');
    expect(slideXml).toContain(`name="${rect.name}"`);
    expect(slideXml).toContain(`name="${image.name}"`);
    // z 序：先矩形后图片
    expect(slideXml.indexOf("FF0000")).toBeLessThan(slideXml.indexOf("<p:pic>"));
    expect(slideXml).toContain('r:embed="rId2"');
    expect(slideXml).toContain('r:embed="rId2"');
  });

  it("旋转、圆角、多尺寸圆角 custGeom、多边形与曲线路径、椭圆", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 15,
      style: {
        fill: { value: "#00ff00" },
        cornerRadius: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
      },
    });
    add(doc, page, "rect", {
      x: 120,
      y: 0,
      width: 100,
      height: 100,
      style: {
        fill: { value: "#0000ff" },
        cornerRadius: { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 },
      },
    });
    add(doc, page, "ellipse", { x: 240, y: 0, width: 50, height: 50, style: { fill: { value: "#ffffff" } } });
    add(doc, page, "polygon", { x: 300, y: 0, width: 60, height: 60, sides: 6, style: { fill: { value: "#000000" } } });
    add(doc, page, "path", {
      x: 380,
      y: 0,
      width: 50,
      height: 50,
      vector: {
        fillRule: "nonzero",
        contours: [
          {
            closed: true,
            anchors: [
              { x: 0, y: 0, inX: 0, inY: 0, outX: 10, outY: 0 },
              { x: 40, y: 40, inX: -10, inY: 0, outX: 0, outY: 0 },
              { x: 50, y: 0, inX: 0, inY: 0, outX: 0, outY: 0 },
            ],
          },
        ],
      },
      style: { fill: { value: "#123456" } },
    });
    const bytes = buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9);
    const xml = xmlOf(bytes, "ppt/slides/slide1.xml");
    expect(xml).toContain('rot="900000"');
    expect(xml).toContain('<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 4000"/></a:avLst></a:prstGeom>');
    expect(xml).toContain("<a:custGeom>");
    expect(xml).toContain('prst="ellipse"');
    expect(xml).toContain("<a:lnTo>");
    expect(xml).toContain("<a:cubicBezTo>");
  });

  it("页面背景：纯色 / 渐变写入 p:bg；栅格背景图置底", () => {
    const { doc, page } = docWithPage();
    page.style.fill = { value: "#102030" };
    add(doc, page, "rect", { x: 0, y: 0, width: 10, height: 10, style: { fill: { value: "#ff0000" } } });
    let bytes = buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9);
    let xml = xmlOf(bytes, "ppt/slides/slide1.xml");
    expect(xml).toContain('<p:bg><p:bgPr><a:solidFill><a:srgbClr val="102030"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>');

    page.style.fill = {
      type: "linear",
      from: { x: 0, y: 0 },
      to: { x: 1, y: 0 },
      stops: [
        { offset: 0, color: { value: "#ff0000" } },
        { offset: 1, color: { value: "#0000ff" } },
      ],
    };
    bytes = buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9);
    xml = xmlOf(bytes, "ppt/slides/slide1.xml");
    expect(xml).toContain("<a:gradFill");
    expect(xml).toContain('<a:lin ang="0" scaled="1"/>');

    page.backgroundImage = { assetId: "bg", fit: "cover" };
    bytes = buildEditablePptx(
      [{ plan: planOf(doc, page.id).pages[0]!, media: { background: PNG, byNode: {} } }],
      SLIDE_16_9,
    );
    const entries = unzipSync(bytes);
    xml = strFromU8(entries["ppt/slides/slide1.xml"]!);
    expect(xml).toContain('name="Background"');
    expect(xml.indexOf('name="Background"')).toBeLessThan(xml.indexOf("FF0000"));
    expect(Object.keys(entries)).toContain("ppt/media/image1.png");
  });
});

describe("原生 PPTX 构造器：文字", () => {
  it("文字框几何、字体、粗斜体下划线字距、显式换行、列表与转义", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", {
      x: 10,
      y: 10,
      width: 200,
      height: 100,
      text: "A <&> B",
      textAutoResize: "auto-height",
      style: {
        fontFamily: "'Inter', 'PingFang SC', sans-serif",
        fontSize: 20,
        fontWeight: 700,
        fontStyle: "italic",
        textDecoration: "underline",
        letterSpacing: 2,
        textAlign: "center",
        textVerticalAlign: "middle",
        fill: { value: "#112233" },
      },
    });
    add(doc, page, "text", {
      x: 10,
      y: 200,
      width: 200,
      height: 80,
      text: "one\ntwo",
      listType: "numbered",
      style: { fontSize: 20 },
    });
    const bytes = buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9);
    const xml = xmlOf(bytes, "ppt/slides/slide1.xml");
    expect(xml).toContain("A &lt;&amp;&gt; B");
    expect(xml).toContain("<a:latin typeface=\"Inter\"/>");
    expect(xml).toContain("<a:ea typeface=\"PingFang SC\"/>");
    expect(xml).toMatch(/<a:rPr[^>]*b="1"[^>]*/);
    expect(xml).toMatch(/<a:rPr[^>]*i="1"[^>]*/);
    expect(xml).toMatch(/<a:rPr[^>]*u="sng"[^>]*/);
    expect(xml).toMatch(/<a:rPr[^>]*sz="1333"[^>]*/);
    expect(xml).toMatch(/<a:rPr[^>]*spc="133"[^>]*/);
    expect(xml).toContain('algn="ctr"');
    expect(xml).toContain('anchor="ctr"');
    expect(xml).toContain('wrap="square"');
    expect(xml).toContain('lIns="0" tIns="0" rIns="0" bIns="0"');
    expect(xml).toContain('<a:buAutoNum type="arabicPeriod"/>');
    expect(xml).toContain("<a:t xml:space=\"preserve\">one</a:t>");
    expect(xml).toContain("<a:t xml:space=\"preserve\">two</a:t>");
  });

  it("auto-width 用 wrap=none；显式换行 a:br；截断文本带省略号", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", { x: 0, y: 0, width: 300, height: 40, text: "single line", style: { fontSize: 20 } });
    add(doc, page, "text", {
      x: 0,
      y: 60,
      width: 80,
      height: 120,
      text: "hello world foo bar",
      textAutoResize: "auto-height",
      style: { fontSize: 16 },
    });
    add(doc, page, "text", {
      x: 0,
      y: 200,
      width: 200,
      height: 34,
      text: "line1\nline2\nline3",
      textAutoResize: "fixed",
      truncate: true,
      style: { fontSize: 20 },
    });
    const xml = xmlOf(buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9), "ppt/slides/slide1.xml");
    expect(xml).toContain('wrap="none"');
    expect(xml).toContain("<a:br/>");
    expect(xml).toContain("…");
  });
});

describe("原生 PPTX 构造器：图片、降级媒体与字体部件", () => {
  it("图片裁切写入 srcRect，透明度与圆角，降级子树以独立媒体嵌入", () => {
    const { doc, page } = docWithPage();
    const image = add(doc, page, "image", {
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      image: {
        assetId: "a1",
        naturalWidth: 400,
        naturalHeight: 200,
        crop: { x: 10, y: 20, width: 200, height: 100 },
      },
      opacity: 0.5,
      style: { cornerRadius: { topLeft: 6, topRight: 6, bottomRight: 6, bottomLeft: 6 } },
    });
    const blurred = add(doc, page, "rect", {
      x: 300,
      y: 0,
      width: 100,
      height: 50,
      style: { fill: { value: "#ff0000" }, effects: [{ type: "layer-blur", visible: true, radius: 4 }] },
    });
    const bytes = buildEditablePptx(
      [{ plan: planOf(doc, page.id).pages[0]!, media: { byNode: { [image.id]: PNG, [blurred.id]: PNG } } }],
      SLIDE_16_9,
    );
    const entries = unzipSync(bytes);
    const xml = strFromU8(entries["ppt/slides/slide1.xml"]!);
    expect(xml).toContain('<a:srcRect l="2500" t="10000" r="47500" b="40000"/>');
    expect(xml).toContain('<a:alphaModFix amt="50000"/>');
    expect(xml).toContain('<a:prstGeom prst="roundRect">');
    expect(Object.keys(entries)).toEqual(expect.arrayContaining(["ppt/media/image1.png", "ppt/media/image2.png"]));
    const rels = relsOf(entries, "ppt/slides/_rels/slide1.xml.rels");
    expect(rels.map((rel) => rel.target)).toEqual(["../slideLayouts/slideLayout1.xml", "../media/image1.png", "../media/image2.png"]);
  });

  it("嵌入字体写入 fntdata、presentation 关系与 embeddedFontLst", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", { x: 0, y: 0, width: 100, height: 30, text: "Hi", style: { fontSize: 20 } });
    const bytes = buildEditablePptx([{ plan: planOf(doc, page.id).pages[0]! }], SLIDE_16_9, {
      fonts: [
        {
          family: "Acme Sans",
          regular: new Uint8Array([1, 2, 3]),
          bold: new Uint8Array([4, 5]),
        },
      ],
    });
    const entries = unzipSync(bytes);
    expect(entries["ppt/fonts/font1.fntdata"]).toEqual(new Uint8Array([1, 2, 3]));
    expect(entries["ppt/fonts/font2.fntdata"]).toEqual(new Uint8Array([4, 5]));
    const pres = strFromU8(entries["ppt/presentation.xml"]!);
    expect(pres).toContain('<p:embeddedFontLst><p:embeddedFont><p:font typeface="Acme Sans"/><p:regular r:id="rId7"/><p:bold r:id="rId8"/></p:embeddedFont></p:embeddedFontLst>');
    const presRels = relsOf(entries, "ppt/_rels/presentation.xml.rels");
    expect(presRels.find((rel) => rel.id === "rId7")).toMatchObject({
      target: "fonts/font1.fntdata",
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/font",
    });
    expect(presRels.find((rel) => rel.id === "rId8")?.target).toBe("fonts/font2.fntdata");
    const names = Object.keys(entries);
    for (const rel of presRels) {
      expect(names).toContain(resolveRel("ppt/_rels/presentation.xml.rels", rel.target));
    }
    const types = strFromU8(entries["[Content_Types].xml"]!);
    expect(types).toContain('<Default Extension="fntdata" ContentType="application/x-fontdata"/>');
  });

  it("缺少媒体或字体部件时抛错；同输入输出字节确定", () => {
    const { doc, page } = docWithPage();
    const image = add(doc, page, "image", {
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      image: { assetId: "a1", naturalWidth: 100, naturalHeight: 100 },
    });
    const plan = planOf(doc, page.id);
    expect(() => buildEditablePptx([{ plan: plan.pages[0]! }], SLIDE_16_9)).toThrow(/缺少图片/);
    const withMedia = (): Uint8Array =>
      buildEditablePptx([{ plan: plan.pages[0]!, media: { byNode: { [image.id]: PNG } } }], SLIDE_16_9);
    expect(withMedia()).toEqual(withMedia());
  });

  it("buildEditablePptxFromPlan 便捷入口与 escapeXml / parseCssColor", () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", { x: 0, y: 0, width: 10, height: 10, style: { fill: { value: "rgba(255,0,0,0.5)" } } });
    const plan = planOf(doc, page.id);
    const bytes = buildEditablePptxFromPlan(plan, { slideSize: SLIDE_16_9 });
    const xml = xmlOf(bytes, "ppt/slides/slide1.xml");
    expect(xml).toContain('<a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr>');
    expect(escapeXml("a\"b'c&<")).toBe("a&quot;b&apos;c&amp;&lt;");
    expect(parseCssColor("#0f172a29")).toMatchObject({ r: 15 / 255, g: 23 / 255, b: 42 / 255 });
    expect(parseCssColor("#0f172a29").a).toBeCloseTo(0x29 / 255, 5);
  });
});
