/**
 * 页面级 PPTX 导出（R20 / ADR-0043）：纯函数部分。
 *
 * - 画布尺寸：16:9 / 4:3 / 跟随页面（页面像素按 96 px/in → 9525 EMU/px）；
 * - 取景：页面与画布比例不一致时等比 contain 居中，白色留边；
 * - 打包：自写最小 OOXML + fflate.zipSync，零新依赖、输出确定性。
 *
 * 渲染页面、写盘与界面在其余模块；这里不碰 DOM，便于在 Node 下单测。
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import type { DocState, NodeId } from "@sqraft/core";
import { imageRefsOf } from "./image-assets";

/** 每英寸 CSS 像素数（与页面尺寸单位一致）。 */
export const PX_PER_INCH = 96;
/** 每页固定 2x 渲染（R20 口径）。 */
export const PPTX_SCALE = 2;
/** 与 PNG 导出一致的画布像素护栏（超过则整份中止）。 */
export const MAX_PPTX_PIXELS = 80_000_000;
/** 1 CSS px = 1/96 in = 9525 EMU。 */
export const EMU_PER_PX = 9525;
/**
 * ZIP 条目固定时间（本地 2000-01-01 00:00）：DOS 时间写的是本地字段，用本地构造才跨时区字节一致。
 * 不要传 `0` 或 UTC 毫秒：fflate 的 wzh 会按本地时区还原日期，落到 1980 年前会触发 err(10)。
 */
export const PPTX_ZIP_MTIME = new Date(2000, 0, 1, 0, 0, 0);

export interface PageSize {
  width: number;
  height: number;
}

export interface SlideSize {
  /** 幻灯片宽度（EMU） */
  cx: number;
  /** 幻灯片高度（EMU） */
  cy: number;
}

export interface SlideRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PptxRatio = "16:9" | "4:3" | "follow";

/** 标准宽屏：13.333… × 7.5 in。 */
export const SLIDE_16_9: SlideSize = { cx: 12192000, cy: 6858000 };
/** 标准 4:3：10 × 7.5 in。 */
export const SLIDE_4_3: SlideSize = { cx: 9144000, cy: 6858000 };

export interface PptxSlideInput {
  /** 整页 2x PNG 的原始字节 */
  png: Uint8Array;
  /** 页面尺寸（文档 px），用于计算 contain 取景 */
  page: PageSize;
}

function samePageSize(a: PageSize, b: PageSize): boolean {
  return a.width === b.width && a.height === b.height;
}

function validPageSize(page: PageSize): boolean {
  return Number.isFinite(page.width) && Number.isFinite(page.height) && page.width > 0 && page.height > 0;
}

/** 所选页面尺寸完全一致（且非空）时才能「跟随页面」。 */
export function canFollowPages(pages: readonly PageSize[]): boolean {
  if (pages.length === 0) return false;
  const first = pages[0]!;
  if (!validPageSize(first)) return false;
  return pages.every((page) => validPageSize(page) && samePageSize(page, first));
}

/**
 * 解析画布尺寸。`follow` 在所选页面为空 / 尺寸不一致 / 尺寸非法时返回 null，
 * 由调用方禁用该选项并提示；固定比例不依赖页面。
 */
export function slideSizeOf(ratio: PptxRatio, pages: readonly PageSize[]): SlideSize | null {
  if (ratio === "16:9") return { ...SLIDE_16_9 };
  if (ratio === "4:3") return { ...SLIDE_4_3 };
  if (!canFollowPages(pages)) return null;
  const page = pages[0]!;
  return {
    cx: Math.round(page.width * EMU_PER_PX),
    cy: Math.round(page.height * EMU_PER_PX),
  };
}

/** 页面在幻灯片画布里的 contain 矩形（EMU）：等比居中，不裁切、不拉伸。 */
export function containRect(page: PageSize, slide: SlideSize): SlideRect {
  const pageW = page.width * EMU_PER_PX;
  const pageH = page.height * EMU_PER_PX;
  const scale = Math.min(slide.cx / pageW, slide.cy / pageH);
  const width = Math.min(slide.cx, Math.max(1, Math.round(pageW * scale)));
  const height = Math.min(slide.cy, Math.max(1, Math.round(pageH * scale)));
  return {
    x: Math.max(0, Math.floor((slide.cx - width) / 2)),
    y: Math.max(0, Math.floor((slide.cy - height) / 2)),
    width,
    height,
  };
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function contentTypesXml(slideCount: number): string {
  const slideOverrides = Array.from(
    { length: slideCount },
    (_, index) =>
      `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  ).join("");
  return `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="png" ContentType="image/png"/>` +
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
    `<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>` +
    `<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>` +
    `<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    slideOverrides +
    `</Types>`;
}

function rootRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/officeDocument" Target="ppt/presentation.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="${REL_TYPE}/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`;
}

function presentationXml(slideCount: number, slideSize: SlideSize): string {
  const slideIds = Array.from(
    { length: slideCount },
    (_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`,
  ).join("");
  const sizeType =
    slideSize.cx === SLIDE_16_9.cx && slideSize.cy === SLIDE_16_9.cy
      ? ' type="screen16x9"'
      : slideSize.cx === SLIDE_4_3.cx && slideSize.cy === SLIDE_4_3.cy
        ? ' type="screen4x3"'
        : ' type="custom"';
  return `${XML_DECL}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${slideIds}</p:sldIdLst>` +
    `<p:sldSz cx="${slideSize.cx}" cy="${slideSize.cy}"${sizeType}/>` +
    `<p:notesSz cx="6858000" cy="9144000"/>` +
    `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle>` +
    `</p:presentation>`;
}

function presentationRelsXml(slideCount: number): string {
  const items: string[] = [
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ];
  for (let index = 0; index < slideCount; index += 1) {
    items.push(
      `<Relationship Id="rId${index + 2}" Type="${REL_TYPE}/slide" Target="slides/slide${index + 1}.xml"/>`,
    );
  }
  let next = slideCount + 2;
  items.push(
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/presProps" Target="presProps.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/viewProps" Target="viewProps.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/tableStyles" Target="tableStyles.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/theme" Target="theme/theme1.xml"/>`,
  );
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">${items.join("")}</Relationships>`;
}

const EMPTY_SP_TREE =
  `<p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
  `</p:spTree>`;

function slideMasterXml(): string {
  return `${XML_DECL}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    EMPTY_SP_TREE +
    `</p:cSld>` +
    `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>` +
    `</p:sldMaster>`;
}

function slideMasterRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_TYPE}/theme" Target="../theme/theme1.xml"/>` +
    `</Relationships>`;
}

function slideLayoutXml(): string {
  return `${XML_DECL}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">` +
    `<p:cSld name="Blank">${EMPTY_SP_TREE}</p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sldLayout>`;
}

function slideLayoutRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
    `</Relationships>`;
}

function themeXml(): string {
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  const line = `<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
  return `${XML_DECL}<a:theme xmlns:a="${NS_A}" name="Office Theme">` +
    `<a:themeElements>` +
    `<a:clrScheme name="Office">` +
    `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>` +
    `<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="1F497D"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="EEECE1"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>` +
    `<a:accent2><a:srgbClr val="C0504D"/></a:accent2>` +
    `<a:accent3><a:srgbClr val="9BBB59"/></a:accent3>` +
    `<a:accent4><a:srgbClr val="8064A2"/></a:accent4>` +
    `<a:accent5><a:srgbClr val="4BACC6"/></a:accent5>` +
    `<a:accent6><a:srgbClr val="F79646"/></a:accent6>` +
    `<a:hlink><a:srgbClr val="0000FF"/></a:hlink>` +
    `<a:folHlink><a:srgbClr val="800080"/></a:folHlink>` +
    `</a:clrScheme>` +
    `<a:fontScheme name="Office">` +
    `<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>` +
    `<a:fmtScheme name="Office">` +
    `<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>` +
    `<a:lnStyleLst>${line}${line}${line}</a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>` +
    `</a:fmtScheme>` +
    `</a:themeElements>` +
    `<a:objectDefaults/><a:extraClrSchemeLst/>` +
    `</a:theme>`;
}

function presPropsXml(): string {
  return `${XML_DECL}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`;
}

function viewPropsXml(): string {
  return `${XML_DECL}<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" lastView="sldThumbnailView">` +
    `<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>` +
    `<p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr>` +
    `<p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr>` +
    `<p:gridSpacing cx="76200" cy="76200"/>` +
    `</p:viewPr>`;
}

function tableStylesXml(): string {
  return `${XML_DECL}<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;
}

function corePropsXml(): string {
  return `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>Sqraft</dc:title><dc:creator>Sqraft</dc:creator><cp:lastModifiedBy>Sqraft</cp:lastModifiedBy><cp:revision>1</cp:revision>` +
    `</cp:coreProperties>`;
}

function appPropsXml(slideCount: number): string {
  return `${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>Sqraft</Application><PresentationFormat>On-screen Show</PresentationFormat><Slides>${slideCount}</Slides>` +
    `<Notes>0</Notes><HiddenSlides>0</HiddenSlides><MMClips>0</MMClips><ScaleCrop>false</ScaleCrop>` +
    `<LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0000</AppVersion>` +
    `</Properties>`;
}

function slideXml(index: number, rect: SlideRect): string {
  return `${XML_DECL}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="2" name="Slide ${index}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${rect.x}" y="${rect.y}"/><a:ext cx="${rect.width}" cy="${rect.height}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:pic>` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`;
}

function slideRelsXml(index: number): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_TYPE}/image" Target="../media/image${index}.png"/>` +
    `</Relationships>`;
}

/**
 * 把每页 PNG 打成最小 PPTX（OPC zip）。`slides` 顺序即幻灯片顺序。
 * 输出确定：通过固定 `PPTX_ZIP_MTIME` 让每条 ZIP 头不取当前时间，也不含随机数；
 * XML 走常规压缩，PNG 只存储（已压缩）。
 */
export function buildPptx(slides: readonly PptxSlideInput[], slideSize: SlideSize): Uint8Array {
  if (slides.length === 0) throw new Error("至少需要一页幻灯片");
  if (slideSize.cx <= 0 || slideSize.cy <= 0) throw new Error("幻灯片尺寸非法");

  const xml = (text: string): [Uint8Array, { level: 0 | 6 }] => [strToU8(text), { level: 6 }];
  const files: Zippable = {
    "[Content_Types].xml": xml(contentTypesXml(slides.length)),
    "_rels/.rels": xml(rootRelsXml()),
    "docProps/core.xml": xml(corePropsXml()),
    "docProps/app.xml": xml(appPropsXml(slides.length)),
    "ppt/presentation.xml": xml(presentationXml(slides.length, slideSize)),
    "ppt/_rels/presentation.xml.rels": xml(presentationRelsXml(slides.length)),
    "ppt/presProps.xml": xml(presPropsXml()),
    "ppt/viewProps.xml": xml(viewPropsXml()),
    "ppt/tableStyles.xml": xml(tableStylesXml()),
    "ppt/theme/theme1.xml": xml(themeXml()),
    "ppt/slideMasters/slideMaster1.xml": xml(slideMasterXml()),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": xml(slideMasterRelsXml()),
    "ppt/slideLayouts/slideLayout1.xml": xml(slideLayoutXml()),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": xml(slideLayoutRelsXml()),
  };

  slides.forEach((slide, index) => {
    const number = index + 1;
    if (slide.png.length === 0) throw new Error(`第 ${number} 页图片为空`);
    files[`ppt/slides/slide${number}.xml`] = xml(slideXml(number, containRect(slide.page, slideSize)));
    files[`ppt/slides/_rels/slide${number}.xml.rels`] = xml(slideRelsXml(number));
    files[`ppt/media/image${number}.png`] = [slide.png, { level: 0 }];
  });

  return zipSync(files, { mtime: PPTX_ZIP_MTIME });
}

/* ---------- 导出流程（可注入依赖，便于在 Node 下单测） ---------- */

export type PptxExportFailure =
  | { code: "no-pages" }
  | { code: "missing-page" }
  | { code: "too-large"; page: number }
  | { code: "render-failed"; page: number }
  | { code: "follow-unavailable" }
  | { code: "build-failed"; detail: string }
  | { code: "save"; message: string };

export interface PptxSaveOutcome {
  /** 兼容 SaveAsResult：导出的保存路径不会产生 conflict，但类型上放宽 */
  status: "ok" | "canceled" | "error" | "conflict";
  name?: string;
  message?: string;
}

export interface PptxExportRunDeps {
  doc: DocState;
  /** 本次导出顺序（页面 id） */
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
  suggestedName: string;
  waitFonts(): Promise<void>;
  ensureAsset(assetId: string): Promise<unknown>;
  /** 链接图返回 null 视为失败（计入提示数量，不阻断导出） */
  ensureLinked(url: string): Promise<unknown | null>;
  /** 返回整页 PNG 的 data URL */
  renderPage(pageId: NodeId): Promise<string>;
  save(request: { suggestedName: string; bytes: Uint8Array; format: "pptx" }): Promise<PptxSaveOutcome>;
  onProgress?(current: number, total: number): void;
}

export type PptxExportRunResult =
  | { status: "ok"; name: string; linkedFailed: number; bytes: number; pages: number }
  | { status: "canceled"; linkedFailed: number; pages: number }
  | { status: "error"; failure: PptxExportFailure; linkedFailed: number; pages: number };

function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("无效的图片 data URL");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * 页面级 PPTX 导出流程：校验页面 → 等字体 → 预载图片（链接图失败只计数）→
 * 按顺序逐页渲染 2x PNG（进度回调）→ 最小 OOXML 打包 → 交给保存框原子落盘。
 * 任一页渲染失败 / 超像素护栏都整份中止，不写出半份文件。
 */
export async function runPptxExport(deps: PptxExportRunDeps): Promise<PptxExportRunResult> {
  const total = deps.pageIds.length;
  if (total === 0) {
    return { status: "error", failure: { code: "no-pages" }, linkedFailed: 0, pages: 0 };
  }

  const pages: { id: NodeId; size: PageSize }[] = [];
  for (const id of deps.pageIds) {
    const node = deps.doc.nodes[id];
    if (!node || node.type !== "page") {
      return { status: "error", failure: { code: "missing-page" }, linkedFailed: 0, pages: total };
    }
    pages.push({ id, size: { width: node.width, height: node.height } });
  }

  const slideSize = slideSizeOf(deps.ratio, pages.map((page) => page.size));
  if (!slideSize) {
    return { status: "error", failure: { code: "follow-unavailable" }, linkedFailed: 0, pages: total };
  }

  for (let index = 0; index < pages.length; index += 1) {
    const size = pages[index]!.size;
    const width = Math.max(1, Math.round(size.width * PPTX_SCALE));
    const height = Math.max(1, Math.round(size.height * PPTX_SCALE));
    if (!(size.width > 0) || !(size.height > 0)) {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, linkedFailed: 0, pages: total };
    }
    if (width * height > MAX_PPTX_PIXELS) {
      return { status: "error", failure: { code: "too-large", page: index + 1 }, linkedFailed: 0, pages: total };
    }
  }

  try {
    await deps.waitFonts();
  } catch {
    // 字体等待失败退回系统字体继续导出，不让整个 PPTX 因字体加载异常失败
  }

  const assetIds = new Set<string>();
  const urls = new Set<string>();
  for (const page of pages) {
    const refs = imageRefsOf(deps.doc, { pageId: page.id });
    for (const id of refs.assetIds) assetIds.add(id);
    for (const url of refs.urls) urls.add(url);
  }
  await Promise.all([...assetIds].map((id) => deps.ensureAsset(id).catch(() => null)));
  const linkedResults = await Promise.all(
    [...urls].map((url) => deps.ensureLinked(url).catch(() => null)),
  );
  const linkedFailed = linkedResults.filter((result) => !result).length;

  const slides: PptxSlideInput[] = [];
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]!;
    deps.onProgress?.(index + 1, total);
    let dataUrl: string;
    try {
      dataUrl = await deps.renderPage(page.id);
    } catch {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, linkedFailed, pages: total };
    }
    if (!dataUrl) {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, linkedFailed, pages: total };
    }
    let png: Uint8Array;
    try {
      png = decodeDataUrl(dataUrl);
    } catch {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, linkedFailed, pages: total };
    }
    if (png.length === 0) {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, linkedFailed, pages: total };
    }
    slides.push({ png, page: page.size });
  }

  let bytes: Uint8Array;
  try {
    bytes = buildPptx(slides, slideSize);
  } catch (error) {
    return {
      status: "error",
      failure: { code: "build-failed", detail: error instanceof Error ? error.message : String(error) },
      linkedFailed,
      pages: total,
    };
  }

  let outcome: PptxSaveOutcome;
  try {
    outcome = await deps.save({ suggestedName: deps.suggestedName, bytes, format: "pptx" });
  } catch (error) {
    return {
      status: "error",
      failure: { code: "save", message: error instanceof Error ? error.message : String(error) },
      linkedFailed,
      pages: total,
    };
  }
  if (outcome.status === "canceled") return { status: "canceled", linkedFailed, pages: total };
  if (outcome.status !== "ok") {
    return {
      status: "error",
      failure: { code: "save", message: outcome.message ?? "" },
      linkedFailed,
      pages: total,
    };
  }
  return { status: "ok", name: outcome.name ?? deps.suggestedName, linkedFailed, bytes: bytes.length, pages: total };
}
