/**
 * Agent 输入坞 `@` 引用工作区文件的纯逻辑（不碰 DOM / IPC，便于单测）：
 * - 只在行首或空白（含换行）后键入 `@` 时触发；筛选词到空白 / 换行为止；
 * - 浮层打开期间只在 token 内更新筛选词，出现空白、删除 `@` 或光标离开即失效；
 * - 候选项按相对路径不区分大小写过滤（排序与数量上限由主进程列表决定）；
 * - 输入框里的 `@文件名` 是不可拆分的原子 token：高亮、整段快速删除、光标吸附不进入内部，
 *   并携带对应附件身份用于与附件 chip 双向联动移除。
 */
import type { AiAttachmentEntryKind } from "../shared/ai-files";
import type { AiWorkspaceAttachmentFile } from "../shared/ipc";

export interface MentionToken {
  /** `@` 在文本中的下标 */
  start: number;
  /** 筛选词结束处的光标下标 */
  caret: number;
  /** `@` 与光标之间的筛选词（不含空白） */
  query: string;
}

export interface MentionInsertion {
  value: string;
  caret: number;
}

/** `@文件名` token 对应的附件：文本/文档按相对路径，图片按图片 id；图片同时记录来源路径以阻止重复引用 */
export type MentionSpanTarget =
  | { kind: "file"; name: string }
  | { kind: "image"; id: string; path: string };

/** 输入框里已插入的 `@文件名` token 范围（end 不含尾部空格） */
export interface MentionSpan {
  /** 稳定 id：span 平移 / 移除后保留，用于失败回滚时精确删除本次插入的 token */
  id: string;
  start: number;
  end: number;
  target: MentionSpanTarget;
}

/** 文本编辑在旧文本中的替换区间 [start, end)；折叠插入时 start === end */
export interface MentionTextEdit {
  start: number;
  end: number;
}

let mentionSeq = 0;

/** 生成新的 token id（只用于 UI 状态，不在命令执行期调用）。 */
export function newMentionSpanId(): string {
  mentionSeq += 1;
  return `mention_${Date.now()}_${mentionSeq}`;
}

export interface MentionSegment {
  text: string;
  mention: boolean;
  /** 与相邻 token 只隔空格（或紧贴普通文字）的一侧，高亮胶囊需要收窄外扩量留出间距 */
  tightLeft?: boolean;
  tightRight?: boolean;
}

export interface MentionDeleteRange {
  start: number;
  end: number;
  caret: number;
}

export interface MentionSpanUpdate {
  spans: MentionSpan[];
  /** 因与编辑重叠 / 失效而被丢弃的 span（由调用方联动移除附件） */
  dropped: MentionSpan[];
}

export interface MentionSelection {
  start: number;
  end: number;
}

export function mentionTargetsEqual(a: MentionSpanTarget, b: MentionSpanTarget): boolean {
  if (a.kind === "file" && b.kind === "file") return a.name === b.name;
  if (a.kind === "image" && b.kind === "image") return a.id === b.id;
  return false;
}

/** 下标处是否允许触发 `@`：行首或前一个字符是空白 / 换行。 */
export function isMentionBoundary(value: string, index: number): boolean {
  if (index <= 0) return true;
  return /\s/.test(value[index - 1]!);
}

/**
 * 浮层关闭时的输入变化：是否刚刚在合法边界键入了 `@`（支持替换选中文本）。
 * 粘贴多字符、或 `@` 出现在邮箱 / 单词中都不触发。
 */
export function detectTypedMention(prevValue: string, nextValue: string, caret: number): MentionToken | null {
  if (caret <= 0 || caret > nextValue.length) return null;
  const insertedIndex = caret - 1;
  if (nextValue[insertedIndex] !== "@") return null;
  const prefix = nextValue.slice(0, insertedIndex);
  const suffix = nextValue.slice(caret);
  if (!prevValue.startsWith(prefix) || !prevValue.endsWith(suffix)) return null;
  if (prefix.length + suffix.length > prevValue.length) return null;
  if (!isMentionBoundary(nextValue, insertedIndex)) return null;
  return { start: insertedIndex, caret, query: "" };
}

/** 浮层打开期间按当前文本与光标重新推导 token；遇到空白 / 换行 / 删除 `@` / 光标越界返回 null。 */
export function refreshMentionToken(value: string, caret: number, start: number): MentionToken | null {
  if (start < 0 || start >= value.length || value[start] !== "@") return null;
  if (!isMentionBoundary(value, start)) return null;
  if (caret < start + 1 || caret > value.length) return null;
  const query = value.slice(start + 1, caret);
  if (/\s/.test(query)) return null;
  return { start, caret, query };
}

/** 按文件名与相对路径不区分大小写过滤（相对路径已包含文件名）。 */
export function filterMentionFiles(
  files: readonly AiWorkspaceAttachmentFile[],
  query: string,
  excludedPaths: ReadonlySet<string> = new Set(),
): AiWorkspaceAttachmentFile[] {
  const needle = query.toLowerCase();
  return files.filter(
    (file) => !excludedPaths.has(file.path) && (!needle || file.path.toLowerCase().includes(needle)),
  );
}

/** 返回已被 `@` 引用的工作区相对路径；图片按来源路径去重，而附件仍按图片 id 联动。 */
export function mentionedWorkspacePaths(spans: readonly MentionSpan[]): Set<string> {
  const paths = new Set<string>();
  for (const span of spans) {
    if (span.target.kind === "file") paths.add(span.target.name);
    else paths.add(span.target.path);
  }
  return paths;
}

/** 候选展示拆分：文件名 + 所在目录（根目录文件 dir 为空字符串）。 */
export function splitMentionPath(path: string): { name: string; dir: string } {
  const index = path.lastIndexOf("/");
  if (index < 0) return { name: path, dir: "" };
  return { name: path.slice(index + 1), dir: path.slice(0, index) };
}

/** 用 `@文件名 ` 替换 token（保留 token 之后的文字），返回新文本与光标位置。 */
export function insertMentionReference(value: string, token: MentionToken, fileName: string): MentionInsertion {
  const inserted = `@${fileName} `;
  return {
    value: value.slice(0, token.start) + inserted + value.slice(token.caret),
    caret: token.start + inserted.length,
  };
}

/** 键盘上下移动高亮（循环）。 */
export function moveMentionActive(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (index + delta + count) % count;
}

/** 过滤掉越界 / 重叠 / 不再是 `@` 边界的 span，并按起点排序。 */
export function normalizeMentionSpans(text: string, spans: readonly MentionSpan[]): MentionSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const out: MentionSpan[] = [];
  for (const span of sorted) {
    const start = Math.max(0, Math.floor(span.start));
    const end = Math.min(text.length, Math.floor(span.end));
    if (end - start < 2) continue;
    if (text[start] !== "@") continue;
    if (!isMentionBoundary(text, start)) continue;
    if (/\n/.test(text.slice(start, end))) continue;
    const last = out.at(-1);
    if (last && start < last.end) continue;
    out.push({ id: span.id, start, end, target: span.target });
  }
  return out;
}

/**
 * 文本被编辑后按显式编辑区间平移 / 丢弃 token span：
 * 不靠猜公共前缀 / 后缀或全局长度差就近匹配（同名不同目录的 token 文本相同，会错配目标）；
 * 编辑区间完全在 token 之前 / 之后则平移，插入点落在原子单位内部或替换区间与 token 重叠则丢弃并记入 dropped。
 * 尾部空格属于原子单位：在「文件名与空格之间」插入也会丢弃 token，避免产生半个高亮 token。
 */
export function updateMentionSpans(
  prevText: string,
  nextText: string,
  spans: readonly MentionSpan[],
  edit: MentionTextEdit,
): MentionSpanUpdate {
  const valid = normalizeMentionSpans(prevText, spans);
  const validIds = new Set(valid.map((span) => span.id));
  const dropped: MentionSpan[] = [];
  for (const original of spans) {
    if (!validIds.has(original.id)) dropped.push({ ...original });
  }
  if (prevText === nextText) return { spans: valid, dropped };
  if (spans.length === 0) return { spans: [], dropped: [] };
  const editStart = Math.min(Math.max(0, Math.floor(edit.start)), prevText.length);
  const rawEditEnd = Math.max(editStart, Math.floor(edit.end));
  const editEnd = Math.min(rawEditEnd, prevText.length);
  const shift = nextText.length - prevText.length;
  const shifted: Array<{ span: MentionSpan; original: MentionSpan }> = [];
  for (const span of valid) {
    const unitEnd = mentionRightEdge(prevText, span);
    let nextSpan: MentionSpan | null = null;
    if (editStart === editEnd) {
      const pos = editStart;
      if (pos <= span.start) {
        nextSpan = { id: span.id, start: span.start + shift, end: span.end + shift, target: span.target };
      } else if (pos >= unitEnd) {
        nextSpan = { ...span };
      }
      // pos 落在 (span.start, unitEnd) 内：改到 token 内部 / 文件名与尾部空格之间，丢弃
    } else {
      if (span.end <= editStart) nextSpan = { ...span };
      else if (span.start >= editEnd) {
        nextSpan = { id: span.id, start: span.start + shift, end: span.end + shift, target: span.target };
      }
      // 替换区间与 token 重叠：丢弃
    }
    if (nextSpan) shifted.push({ span: nextSpan, original: span });
    else dropped.push({ ...span });
  }
  const normalized = normalizeMentionSpans(
    nextText,
    shifted.map((item) => item.span),
  );
  const survivedIds = new Set(normalized.map((span) => span.id));
  for (const item of shifted) {
    if (!survivedIds.has(item.span.id)) dropped.push({ ...item.original });
  }
  return { spans: normalized, dropped };
}

/** 把输入框文本切成普通段与 `@文件名` token 段（供镜像高亮层渲染）。 */
export function mentionSegments(text: string, spans: readonly MentionSpan[]): MentionSegment[] {
  const valid = normalizeMentionSpans(text, spans);
  if (valid.length === 0) return text ? [{ text, mention: false }] : [];
  const segments: MentionSegment[] = [];
  let cursor = 0;
  for (const span of valid) {
    if (span.start > cursor) segments.push({ text: text.slice(cursor, span.start), mention: false });
    segments.push({ text: text.slice(span.start, span.end), mention: true, tightLeft: false, tightRight: false });
    cursor = span.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false });
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (!segment.mention) continue;
    const prev = segments[index - 1];
    const next = segments[index + 1];
    if (prev && !prev.mention) {
      const onlyHorizontalSpace = /^[ \t]+$/.test(prev.text);
      const prevMention = segments[index - 2]?.mention === true;
      if ((onlyHorizontalSpace && prevMention) || (!onlyHorizontalSpace && !/\s$/.test(prev.text))) {
        segment.tightLeft = true;
      }
    }
    if (next) {
      if (next.mention) {
        segment.tightRight = true;
      } else {
        const onlyHorizontalSpace = /^[ \t]+$/.test(next.text);
        const nextMention = segments[index + 2]?.mention === true;
        if ((onlyHorizontalSpace && nextMention) || (!onlyHorizontalSpace && !/^\s/.test(next.text))) {
          segment.tightRight = true;
        }
      }
    }
  }
  return segments;
}

/** 光标落在 / 紧贴某个 `@文件名` token（含尾部空格）时返回该 span。 */
export function mentionSpanAt(
  text: string,
  spans: readonly MentionSpan[],
  caret: number,
): MentionSpan | null {
  const valid = normalizeMentionSpans(text, spans);
  for (const span of valid) {
    const unit = mentionUnitRange(text, span);
    if (caret >= unit.start && caret <= unit.end) return span;
  }
  return null;
}

/**
 * 快速删除 token：Backspace 在 token 内 / 末尾（含尾部空格后）或 Delete 在 token 内时，
 * 一次性删除整个 `@文件名 `（含尾部空格），返回删除范围与新光标位置；否则返回 null 走默认行为。
 */
export function mentionDeleteRange(
  text: string,
  spans: readonly MentionSpan[],
  caret: number,
  key: "Backspace" | "Delete",
): MentionDeleteRange | null {
  const valid = normalizeMentionSpans(text, spans);
  for (const span of valid) {
    const unit = mentionUnitRange(text, span);
    if (key === "Backspace") {
      if (caret > unit.start && caret <= unit.end) return { start: unit.start, end: unit.end, caret: unit.start };
    } else if (caret >= unit.start && caret < unit.end) {
      return { start: unit.start, end: unit.end, caret: unit.start };
    }
  }
  return null;
}

/** token 右侧可落光标的位置：尾部有空格时跳过空格，避免光标停在文件名与空格间导致输入粘进 token 文字。 */
export function mentionRightEdge(text: string, span: MentionSpan): number {
  return text[span.end] === " " ? span.end + 1 : span.end;
}

/** 原子单位范围：token 文本 + 紧跟的一个尾部空格（存在时）；光标 / 选区 / 删除 / 方向键统一按此范围处理。 */
export function mentionUnitRange(text: string, span: MentionSpan): MentionSelection {
  return { start: span.start, end: mentionRightEdge(text, span) };
}

/** 把光标吸附到原子单位外：落在内部（含文件名与尾部空格之间）时按偏好返回最近边界，绝不停在中间。 */
export function snapMentionCaret(
  text: string,
  spans: readonly MentionSpan[],
  caret: number,
  prefer: "nearest" | "start" | "end" = "nearest",
): number {
  const valid = normalizeMentionSpans(text, spans);
  for (const span of valid) {
    const unit = mentionUnitRange(text, span);
    if (caret <= unit.start || caret >= unit.end) continue;
    if (prefer === "start") return unit.start;
    if (prefer === "end") return unit.end;
    return caret - unit.start <= unit.end - caret ? unit.start : unit.end;
  }
  return caret;
}

/**
 * 选区端点归一：折叠光标按最近边界吸附；非折叠选区只要碰到 token 内部，
 * 就把该端点扩到 token 边界（同一 token 两端都在内部时选中整个 token），绝不产生半个 token 的选区。
 */
export function normalizeMentionSelection(
  text: string,
  spans: readonly MentionSpan[],
  start: number,
  end: number,
): MentionSelection {
  if (start === end) {
    const caret = snapMentionCaret(text, spans, start, "nearest");
    return { start: caret, end: caret };
  }
  const valid = normalizeMentionSpans(text, spans);
  let nextStart = start;
  let nextEnd = end;
  for (const span of valid) {
    const unit = mentionUnitRange(text, span);
    const insideStart = nextStart > unit.start && nextStart < unit.end;
    const insideEnd = nextEnd > unit.start && nextEnd < unit.end;
    if (insideStart && insideEnd) {
      nextStart = unit.start;
      nextEnd = unit.end;
      break;
    }
    if (insideStart) nextStart = unit.start;
    if (insideEnd) nextEnd = unit.end;
  }
  return { start: nextStart, end: nextEnd };
}

/** 方向键跨 token 跳转：落在 token 内部 / 贴边时跨到另一端（右端含尾部空格），否则返回 null 走默认移动。 */
export function mentionArrowTarget(
  text: string,
  spans: readonly MentionSpan[],
  caret: number,
  direction: -1 | 1,
): number | null {
  const valid = normalizeMentionSpans(text, spans);
  for (const span of valid) {
    const unit = mentionUnitRange(text, span);
    if (direction === -1) {
      if (caret > unit.start && caret <= unit.end) return unit.start;
    } else if (caret >= unit.start && caret < unit.end) {
      return unit.end;
    }
  }
  return null;
}

/**
 * 删除命中的 token（连同紧跟的一个空格），并返回改写后的文本、平移后的 spans 与被删的 spans。
 * 调用方按被删 span 的目标移除对应附件（或反向：chip 移除时按目标删掉所有对应 token）。
 */
export function removeMentionTokens(
  text: string,
  spans: readonly MentionSpan[],
  match: (span: MentionSpan) => boolean,
): { value: string; spans: MentionSpan[]; removed: MentionSpan[] } {
  const valid = normalizeMentionSpans(text, spans);
  const ranges: Array<{ start: number; end: number; span: MentionSpan }> = [];
  for (const span of valid) {
    if (!match(span)) continue;
    const unit = mentionUnitRange(text, span);
    ranges.push({ start: unit.start, end: unit.end, span });
  }
  if (ranges.length === 0) return { value: text, spans: valid, removed: [] };
  let value = "";
  let cursor = 0;
  for (const range of ranges) {
    value += text.slice(cursor, range.start);
    cursor = range.end;
  }
  value += text.slice(cursor);
  const removed = ranges.map((range) => range.span);
  const kept = valid
    .filter((span) => !match(span))
    .map((span) => {
      const removedBefore = ranges.reduce(
        (sum, range) => (range.end <= span.start ? sum + (range.end - range.start) : sum),
        0,
      );
      return {
        id: span.id,
        start: span.start - removedBefore,
        end: span.end - removedBefore,
        target: span.target,
      };
    });
  return { value, spans: normalizeMentionSpans(value, kept), removed };
}

/** 候选项左侧的类型徽标（沿用 file-chip 的短标签风格）。 */
export function mentionKindBadge(kind: AiAttachmentEntryKind): string {
  switch (kind) {
    case "image":
      return "IMG";
    case "text":
      return "TXT";
    case "pdf":
      return "PDF";
    case "docx":
      return "DOC";
    case "pptx":
      return "PPT";
  }
}
