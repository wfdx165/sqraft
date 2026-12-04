import type { VectorContour, VectorPath } from "@sqraft/core";
import { parsePathData } from "../canvas/svg-path";
import type { IconEntry } from "./catalog";

/**
 * 把一个 Lucide 图标转成画布用的矢量。
 *
 * 目录里每个元素单独一条 `d`：以相对 `m` 开头的元素必须从 (0,0) 起算，
 * 因此逐条解析、再把轮廓拼到一起（不能先把字符串连起来）。
 *
 * `scale` 是插入尺寸相对 24 viewBox 的倍率（16px → 2/3）；描边宽度不跟着缩放，
 * 与画布上"改宽高不改描边"的行为一致。
 *
 * 少于 2 个锚点的子路径直接丢弃（Lucide 里没有，防御手改过的目录）；
 * 闭合但只剩 2 个锚点的轮廓按开放路径处理——闭合并不会多出可见的边。
 */
export function iconVector(entry: IconEntry, scale = 1): VectorPath {
  const contours: VectorContour[] = [];
  for (const path of entry.paths) {
    const subpaths = parsePathData(path);
    if (!subpaths) throw new Error(`icon path invalid: ${entry.name}`);
    for (const subpath of subpaths) {
      if (subpath.anchors.length < 2) continue;
      contours.push({
        closed: subpath.closed && subpath.anchors.length >= 3,
        anchors: subpath.anchors.map((anchor) => ({
          x: anchor.x * scale,
          y: anchor.y * scale,
          inX: anchor.inX * scale,
          inY: anchor.inY * scale,
          outX: anchor.outX * scale,
          outY: anchor.outY * scale,
        })),
      });
    }
  }
  if (contours.length === 0) throw new Error(`icon has no drawable contour: ${entry.name}`);
  return { contours, fillRule: "nonzero" };
}
