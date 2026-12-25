import { fileURLToPath } from "node:url";

const IMAGE_FILE = /\.(png|jpe?g|webp|gif|svg)$/i;

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function splitPathList(text: string): string[] {
  return text
    .split(/[\r\n\0]+/)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry.length > 0 && !entry.startsWith("#"));
}

/**
 * Finder 可能提供 file URL（public.file-url / furl），也可能提供
 * NSFilenamesPboardType 的 plist 文件列表；Windows 资源管理器用 FileNameW / CF_HDROP。
 * 只返回图片绝对路径，不记录或猜测其它内容。
 */
export function clipboardImagePaths(text: string): string[] {
  const candidates = new Set<string>();
  const strings = [
    text,
    ...Array.from(text.matchAll(/<string>([\s\S]*?)<\/string>/gi), (match) =>
      decodeXml(match[1]),
    ),
  ];

  for (const value of strings) {
    for (const line of splitPathList(value)) {
      let path = line;
      if (/^file:\/\//i.test(line)) {
        try {
          path = fileURLToPath(line);
        } catch {
          continue;
        }
      }
      if (IMAGE_FILE.test(path) && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) {
        candidates.add(path);
      }
    }

    // Handle a file URL embedded in a plist or clipboard representation.
    for (const match of value.matchAll(/file:\/\/[^\s<>"'\0]+/gi)) {
      try {
        const path = fileURLToPath(match[0]);
        if (IMAGE_FILE.test(path)) candidates.add(path);
      } catch {
        /* malformed URL */
      }
    }
  }
  return [...candidates];
}

export function isClipboardFileUrlFormat(format: string): boolean {
  const normalized = format.toLowerCase();
  return (
    normalized === "furl" ||
    normalized === "public.file-url" ||
    normalized === "nsfilenamespboardtype" ||
    normalized === "filenamew" ||
    normalized === "filename" ||
    normalized === "cf_hdrop" ||
    normalized === "text/uri-list" ||
    normalized.includes("file-url")
  );
}

/** 解析 Windows 的 CF_HDROP（DROPFILES 结构 + 以 NUL 分隔的文件路径列表）。 */
function decodeDropFiles(bytes: Uint8Array): string[] {
  if (bytes.length < 20) return [];
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = buffer.readUInt32LE(0);
  const wide = buffer.readUInt32LE(16) !== 0;
  if (offset < 20 || offset >= buffer.length) return [];
  const payload = buffer.subarray(offset);
  return splitPathList(wide ? payload.toString("utf16le") : payload.toString("latin1"));
}

/**
 * 把剪贴板原始字节解成可能的路径文本候选。
 * Windows 资源管理器的 FileNameW 是 UTF-16LE、FileName 是 ANSI/UTF-8，CF_HDROP 是二进制结构；
 * 其余 file URL 格式同时尝试 UTF-8 与 UTF-16LE，避免平台差异导致只拿到文件图标。
 */
export function clipboardFileBufferText(format: string, bytes: Uint8Array): string[] {
  const normalized = format.toLowerCase();
  if (normalized === "cf_hdrop") return [decodeDropFiles(bytes).join("\n")];
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (normalized === "filenamew") return [splitPathList(buffer.toString("utf16le")).join("\n")];
  if (normalized === "filename") return [splitPathList(buffer.toString("utf8")).join("\n")];
  return [buffer.toString("utf8"), buffer.toString("utf16le")];
}
