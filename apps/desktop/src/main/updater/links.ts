/**
 * 更新相关的对外链接（纯函数，便于测试）。
 *
 * 不再指向 GitHub Releases：统一落到官网下载页；页面还没上线时由官网自己重定向。
 */
export function downloadPageUrl(): string {
  return "https://sqraft.design/download";
}
