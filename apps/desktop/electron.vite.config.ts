import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/** 把 fonteditor-core 的 woff2.wasm 放到主进程产物目录：运行时按需解码 woff2。 */
function copyFonteditorWasm(): Plugin {
  return {
    name: "sqraft-copy-fonteditor-wasm",
    closeBundle() {
      const source = resolve(__dirname, "node_modules/fonteditor-core/woff2/woff2.wasm");
      if (!existsSync(source)) return;
      const dirs = [resolve(__dirname, "out/main"), resolve(__dirname, "out/main/chunks")];
      for (const dir of dirs) {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        copyFileSync(source, resolve(dir, "woff2.wasm"));
      }
    },
  };
}

/**
 * 三个入口各自独立构建：主进程、preload、渲染层。
 * 渲染层继续用别名直连三个包的源码，改包代码不需要单独构建。
 *
 * 构建期防护（ADR-0030）：三个入口都压缩，且不生成 sourcemap。
 * 线上堆栈默认不可读；需要排障时按 release tag 检出代码、临时打开
 * sourcemap 重建，不保留归档。
 */
const hardenedBuild = {
  minify: "esbuild",
  sourcemap: false,
} as const;


/** 把 `*.woff2?base64` 作为 data URL 字符串内联（Geist 字体内嵌用，避免打包版 fetch file:// 失败）。 */
function assetBase64Plugin(): Plugin {
  const marker = "?base64";
  return {
    name: "sqraft-asset-base64",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!source.endsWith(marker)) return null;
      const resolved = await this.resolve(source.slice(0, -marker.length), importer, { ...options, skipSelf: true });
      return resolved ? `${resolved.id}${marker}` : null;
    },
    load(id) {
      if (!id.endsWith(marker)) return null;
      const file = id.slice(0, -marker.length);
      const bytes = readFileSync(file);
      const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
      const mime =
        ext === ".ttf" ? "font/ttf" : ext === ".otf" ? "font/otf" : ext === ".woff" ? "font/woff" : "font/woff2";
      return `export default ${JSON.stringify(`data:${mime};base64,${bytes.toString("base64")}`)};`;
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), copyFonteditorWasm()],
    build: {
      ...hardenedBuild,
      // 主入口 + 附件解析 utilityProcess 两个独立入口（解压 / PDF 提取不阻塞主进程事件循环）
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          "attachment-worker": resolve(__dirname, "src/main/ai/attachment-worker.ts"),
        },
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "chunks/[name]-[hash].js",
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: hardenedBuild,
  },
  renderer: {
    plugins: [assetBase64Plugin(), vue()],
    build: hardenedBuild,
    resolve: {
      alias: {
        "@sqraft/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
        "@sqraft/render": fileURLToPath(new URL("../../packages/render/src/index.ts", import.meta.url)),
        "@sqraft/ai-tools": fileURLToPath(new URL("../../packages/ai-tools/src/index.ts", import.meta.url)),
      },
    },
  },
});
