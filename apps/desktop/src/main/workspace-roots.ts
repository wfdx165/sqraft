/**
 * 主进程记住的文档目录（工作区根）。
 *
 * 内置 Agent 的文件 IPC 只接受这些目录内的路径：渲染层即使传入任意 root，
 * 也不能越过"当前打开的文档所在目录"去读写其他位置。
 */
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const roots = new Set<string>();

/** 打开 / 保存文档成功后登记其所在目录（同时登记未解析与 realpath 形式）。 */
export async function rememberWorkspacePath(filePath: unknown): Promise<void> {
  if (typeof filePath !== "string" || !filePath.trim()) return;
  const dir = resolve(dirname(filePath));
  roots.add(dir);
  try {
    roots.add(await realpath(dir));
  } catch {
    // 目录还不存在（例如另存失败前）：至少记住 resolve 形式，后续以 openRoot 的 realpath 校验为准
  }
}

export function isKnownWorkspaceRoot(realRoot: string): boolean {
  return roots.has(resolve(realRoot));
}

/** 仅测试用：清空已登记目录。 */
export function resetWorkspaceRootsForTests(): void {
  roots.clear();
}
