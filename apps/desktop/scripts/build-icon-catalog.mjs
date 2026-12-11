/**
 * 生成内置图标库目录：Lucide → `src/renderer/icon-library/catalog.json`。
 *
 * 只在开发期手动跑（`pnpm --filter @sqraft/desktop icons:build`），产物进仓库；
 * 应用构建与运行都不联网、不依赖 lucide 包。
 *
 * 输入是 `lucide-static` 的 `icon-nodes.json`（每个图标的元素数组）与 `tags.json`。
 * 每个 `<path>` 保留原始 `d`；`circle` / `rect` / `line` / `ellipse` / `polyline`
 * 在这里转成等价 `d`，运行时统一用渲染层的 `parsePathData` 解析。
 *
 * 已知取舍：Lucide 里有 27 个图标用 `fill="currentColor"` 画小圆点（person、tag…）。
 * 图标以单条描边矢量落进文档，这些点会按描边圆环渲染，比原图略粗；数量少且都是 1–2px，
 * 不为它们引入第二个填充节点。
 */
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LUCIDE_VERSION = "1.87.0";
/** 与 LUCIDE_VERSION 绑定：升级版本时一起更新，防止拉到的内容和目录对不上。 */
const EXPECTED_SHA256 = {
  "icon-nodes.json": "189f60637d4652e9c1ada997f9fc92783aead25d0ac0b0e158ee3b62ca884630",
  "tags.json": "2cf1c5dd5284ea4e877cad6db41d097110b4f1ec11dad530a0a11613c2308fa7",
};
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src/renderer/icon-library/catalog.json");

/** 去掉浮点尾巴，控制体积；SVG 坐标保留 3 位足够。 */
function num(value) {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function circlePath({ cx, cy, r }) {
  const x = Number(cx);
  const y = Number(cy);
  const radius = Number(r);
  // 两段半圆；a 命令在 parsePathData 里会拆成贝塞尔
  return `M ${num(x - radius)} ${num(y)} a ${num(radius)} ${num(radius)} 0 1 0 ${num(radius * 2)} 0 a ${num(radius)} ${num(radius)} 0 1 0 ${num(-radius * 2)} 0 Z`;
}

function ellipsePath({ cx, cy, rx, ry }) {
  const x = Number(cx);
  const y = Number(cy);
  const a = Number(rx);
  const b = Number(ry ?? rx);
  return `M ${num(x - a)} ${num(y)} a ${num(a)} ${num(b)} 0 1 0 ${num(a * 2)} 0 a ${num(a)} ${num(b)} 0 1 0 ${num(-a * 2)} 0 Z`;
}

function rectPath({ x, y, width, height, rx, ry }) {
  const left = Number(x);
  const top = Number(y);
  const w = Number(width);
  const h = Number(height);
  const radiusX = Math.min(Number(rx ?? 0), w / 2);
  const radiusY = Math.min(Number(ry ?? rx ?? 0), h / 2);
  if (!radiusX && !radiusY) {
    return `M ${num(left)} ${num(top)} H ${num(left + w)} V ${num(top + h)} H ${num(left)} Z`;
  }
  const right = left + w;
  const bottom = top + h;
  return [
    `M ${num(left + radiusX)} ${num(top)}`,
    `H ${num(right - radiusX)}`,
    `A ${num(radiusX)} ${num(radiusY)} 0 0 1 ${num(right)} ${num(top + radiusY)}`,
    `V ${num(bottom - radiusY)}`,
    `A ${num(radiusX)} ${num(radiusY)} 0 0 1 ${num(right - radiusX)} ${num(bottom)}`,
    `H ${num(left + radiusX)}`,
    `A ${num(radiusX)} ${num(radiusY)} 0 0 1 ${num(left)} ${num(bottom - radiusY)}`,
    `V ${num(top + radiusY)}`,
    `A ${num(radiusX)} ${num(radiusY)} 0 0 1 ${num(left + radiusX)} ${num(top)}`,
    "Z",
  ].join(" ");
}

function linePath({ x1, y1, x2, y2 }) {
  return `M ${num(Number(x1))} ${num(Number(y1))} L ${num(Number(x2))} ${num(Number(y2))}`;
}

function polylinePath({ points }) {
  // points 是 "x y x y …"（逗号可有可无），按相邻两个数配成点
  const values = (String(points).match(/-?\d*\.?\d+(?:[eE][+-]?\d+)?/g) ?? []).map(Number);
  if (values.length < 4) return "";
  let d = `M ${num(values[0])} ${num(values[1])}`;
  for (let i = 2; i + 1 < values.length; i += 2) {
    d += ` L ${num(values[i])} ${num(values[i + 1])}`;
  }
  return d;
}

const ELEMENT_BUILDERS = {
  circle: circlePath,
  ellipse: ellipsePath,
  rect: rectPath,
  line: linePath,
  polyline: polylinePath,
};

async function fetchJson(name) {
  const url = `https://unpkg.com/lucide-static@${LUCIDE_VERSION}/${name}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} → ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  const expected = EXPECTED_SHA256[name];
  if (expected && actual !== expected) {
    throw new Error(`${name} checksum mismatch: expected ${expected}, got ${actual}`);
  }
  return JSON.parse(bytes.toString("utf8"));
}

/** 从本地已解包的 lucide-static 目录读，离线重跑时用 `--dir`。 */
async function readLocal(dir, name) {
  return JSON.parse(await readFile(join(dir, name), "utf8"));
}

function buildIcon(name, elements, tags) {
  const paths = [];
  for (const [element, attrs] of elements) {
    if (element === "path") {
      if (typeof attrs.d === "string" && attrs.d.trim()) paths.push(attrs.d.trim());
      continue;
    }
    const build = ELEMENT_BUILDERS[element];
    if (!build) continue;
    const d = build(attrs);
    if (d) paths.push(d);
  }
  if (paths.length === 0) return null;
  return {
    name,
    // 每个元素单独一条：以相对 m 开头的 d 必须从 (0,0) 起算，不能和其它元素拼在一起
    paths,
    tags: Array.isArray(tags) ? tags : [],
  };
}

const dirIndex = process.argv.indexOf("--dir");
const sourceDir = dirIndex >= 0 ? process.argv[dirIndex + 1] : null;
const [nodes, tags, localPackage] = sourceDir
  ? await Promise.all([
      readLocal(sourceDir, "icon-nodes.json"),
      readLocal(sourceDir, "tags.json"),
      readLocal(sourceDir, "package.json").catch(() => null),
    ])
  : [...(await Promise.all([fetchJson("icon-nodes.json"), fetchJson("tags.json")])), null];
const sourceVersion = typeof localPackage?.version === "string" ? localPackage.version : LUCIDE_VERSION;

const icons = [];
const skipped = [];
for (const name of Object.keys(nodes).sort()) {
  const icon = buildIcon(name, nodes[name], tags[name]);
  if (icon) icons.push(icon);
  else skipped.push(name);
}

const catalog = {
  source: `lucide-static@${sourceVersion}`,
  icons,
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(catalog)}\n`, "utf8");

const size = Buffer.byteLength(JSON.stringify(catalog));
console.log(`icons: ${icons.length}`);
console.log(`skipped: ${skipped.length}${skipped.length ? ` (${skipped.join(", ")})` : ""}`);
console.log(`catalog: ${(size / 1024).toFixed(0)} KB → ${OUT}`);
