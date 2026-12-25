import { describe, expect, it } from "vitest";
import { classifyAgentPaste } from "./agent-panel-interactions";

function imageFile(name = "shot.png"): File {
  return new File(["x"], name, { type: "image/png" });
}

describe("Agent 粘贴分类", () => {
  it("图片文件项优先作为附件", () => {
    const file = imageFile();
    expect(
      classifyAgentPaste({ types: ["Files", "text/plain"], imageFiles: [file], fileCount: 1, text: "shot.png" }),
    ).toEqual({ kind: "images", files: [file] });
  });

  it("Finder / 资源管理器复制文件交给主进程读取原文件", () => {
    expect(
      classifyAgentPaste({ types: ["Files", "text/plain"], imageFiles: [], fileCount: 1, text: "shot.png" }),
    ).toEqual({ kind: "clipboard-file" });
    expect(
      classifyAgentPaste({ types: ["Files"], imageFiles: [], fileCount: 0, text: "" }),
    ).toEqual({ kind: "clipboard-file" });
  });

  it("纯文本与 HTML 粘贴不拦截", () => {
    expect(
      classifyAgentPaste({ types: ["text/plain", "text/html"], imageFiles: [], fileCount: 0, text: "hello" }),
    ).toEqual({ kind: "text" });
  });

  it("看似图片路径的纯文本仍按文本处理", () => {
    expect(
      classifyAgentPaste({
        types: ["text/plain"],
        imageFiles: [],
        fileCount: 0,
        text: "/Users/me/Pictures/shot.png",
      }),
    ).toEqual({ kind: "text" });
  });
});
