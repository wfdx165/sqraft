/** 同时写进对话的图片上限：tokens / 请求体都不至于失控。 */
export const MAX_AGENT_IMAGES = 4;
export const MAX_AGENT_IMAGE_EDGE = 2048;
export const MAX_AGENT_IMAGE_BYTES = 3 * 1024 * 1024;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export interface ProcessedAgentImage {
  dataUrl: string;
  mime: string;
  width: number;
  height: number;
}

export function isAcceptedAgentImage(file: File): boolean {
  return ACCEPTED.includes(file.type);
}

function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl.length;
  return Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

/**
 * 粘贴/拖入的图片预处理：GIF 取首帧、长边 ≤ 2048、编码后约 ≤ 3MB。
 * 仅在内存里生成 data URL，不写入文件系统。
 */
export async function processAgentImage(file: File): Promise<ProcessedAgentImage> {
  if (!isAcceptedAgentImage(file)) throw new Error("unsupported image type");
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("cannot decode image");
  }
  const originalWidth = bitmap.width;
  const originalHeight = bitmap.height;
  const scale = Math.min(1, MAX_AGENT_IMAGE_EDGE / Math.max(1, originalWidth, originalHeight));
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const needsCanvas = scale < 1 || file.type === "image/gif" || file.size > MAX_AGENT_IMAGE_BYTES;
  let dataUrl: string;
  let mime: string;
  if (!needsCanvas) {
    dataUrl = await readAsDataUrl(file);
    mime = file.type;
    bitmap.close();
    return { dataUrl, mime, width, height };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("cannot process image");
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  dataUrl = canvas.toDataURL("image/png");
  mime = "image/png";
  if (dataUrlBytes(dataUrl) > MAX_AGENT_IMAGE_BYTES) {
    let best = "";
    for (const quality of [0.85, 0.7, 0.55, 0.4]) {
      const candidate = canvas.toDataURL("image/jpeg", quality);
      best = candidate;
      if (dataUrlBytes(candidate) <= MAX_AGENT_IMAGE_BYTES) break;
    }
    dataUrl = best;
    mime = "image/jpeg";
  }
  if (dataUrlBytes(dataUrl) > MAX_AGENT_IMAGE_BYTES) throw new Error("image too large");
  return { dataUrl, mime, width, height };
}
