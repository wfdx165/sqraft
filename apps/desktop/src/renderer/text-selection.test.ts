// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { hasAgentMessageTextSelection } from "./text-selection";

function selectText(element: Element, start = 0, end = element.textContent?.length ?? 0): void {
  const range = document.createRange();
  range.setStart(element.firstChild ?? element, start);
  range.setEnd(element.firstChild ?? element, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("Agent 消息区文本选区", () => {
  it("messages 内选中的文本返回 true", () => {
    document.body.innerHTML = '<div class="agent-panel"><div class="messages"><p>消息正文</p></div></div>';
    const paragraph = document.querySelector("p")!;
    selectText(paragraph);
    expect(hasAgentMessageTextSelection()).toBe(true);
  });

  it("messages 之外的文本选区返回 false", () => {
    document.body.innerHTML = '<div class="agent-panel"><div class="messages"><p>消息</p></div></div><p id="outside">外部</p>';
    selectText(document.querySelector("#outside")!);
    expect(hasAgentMessageTextSelection()).toBe(false);
  });

  it("没有选区或空白选区返回 false", () => {
    document.body.innerHTML = '<div class="agent-panel"><div class="messages"><p>消息</p></div></div>';
    expect(hasAgentMessageTextSelection()).toBe(false);
    const paragraph = document.querySelector("p")!;
    selectText(paragraph, 0, 1);
    expect(hasAgentMessageTextSelection()).toBe(true);
    selectText(paragraph, 0, 0);
    expect(hasAgentMessageTextSelection()).toBe(false);
  });
});
