import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import { readFileSync } from "node:fs";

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
  plugins: [assetBase64Plugin()],
  test: {
    setupFiles: ["./test/setup-account.ts"],
  },
});
