import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiChatRequest, AiChatResult, AiState } from "../shared/ipc";

const { runTool } = vi.hoisted(() => ({ runTool: vi.fn() }));
vi.mock("./mcp-host", () => ({ runBuiltInAgentTool: runTool }));

const streamHandlers = new Set<(event: { id: string; kind: "text" | "reasoning"; delta: string }) => void>();
const stateHandlers = new Set<(state: AiState) => void>();
let chatHandler: (request: AiChatRequest) => Promise<AiChatResult>;
function testModels(): AiState["models"] {
  return [
    {
      key: "opencode-go::vision",
      providerId: "opencode-go",
      providerName: "OpenCode Go",
      id: "vision",
      name: "Vision",
      vision: true,
      toolCall: true,
      contextWindow: 100000,
      maxOutput: 8000,
    },
    {
      key: "opencode-go::text",
      providerId: "opencode-go",
      providerName: "OpenCode Go",
      id: "text",
      name: "Text",
      vision: false,
      toolCall: true,
      contextWindow: 100000,
      maxOutput: 8000,
    },
  ];
}

function testState(models: AiState["models"] = testModels(), selectedModel = "opencode-go::vision"): AiState {
  return {
    configured: true,
    providers: [],
    models,
    selectedModel,
    noticeSeen: true,
  };
}

let savedState: AiState = testState();

vi.stubGlobal("window", {
  sqraft: {
    platform: "darwin",
    ai: {
      state: vi.fn(async () => savedState),
      setModel: vi.fn(async (model: string) => {
        savedState = { ...savedState, selectedModel: model };
        return savedState;
      }),
      onStateChanged: (handler: (state: AiState) => void) => {
        stateHandlers.add(handler);
        return () => stateHandlers.delete(handler);
      },
      onStream: (handler: (event: { id: string; kind: "text" | "reasoning"; delta: string }) => void) => {
        streamHandlers.add(handler);
        return () => streamHandlers.delete(handler);
      },
      chat: (request: AiChatRequest) => chatHandler(request),
      abort: vi.fn(),
      readWorkspaceFile: vi.fn(async () => ({ ok: false, error: "文件不存在" })),
      listWorkspaceFiles: vi.fn(async () => ({ ok: true, files: [] })),
      listWorkspaceAttachments: vi.fn(async () => ({ ok: true, files: [] })),
      readWorkspaceAttachment: vi.fn(async () => ({ ok: false, code: "unreadable", error: "无法读取" })),
      writeDesignSpec: vi.fn(async () => ({ ok: true, path: "design.md", bytes: 0 })),
      extractAttachment: vi.fn(async () => ({ ok: false, code: "unreadable", error: "无法解析" })),
    },
  },
});

const {
  applyAiState,
  ensureConversation,
  sendAgentMessage,
  continueAgent,
  retryAgent,
  stopAgent,
  enqueueAgentMessage,
  removeQueuedMessage,
  clearQueue,
  newConversationForTab,
  conversationMap,
  aiUi,
} = await import("./agent");
const { createDocTab } = await import("./sessions");
const {
  attachAgentFiles,
  filesForTab,
  clearAgentFiles,
  designSpecUi,
  pendingAttachmentsForTab,
  visibleFileAttachmentsForTab,
} = await import("./agent-files");
const { attachWorkspaceImage, validateWorkspaceImage } = await import("./agent-input");
const { toastUi } = await import("./toast");
const { MAX_AI_DOCUMENT_BYTES } = await import("../shared/ai-files");
const { agentNotifyUi, clearAgentUnread, hasUnreadAgent } = await import("./agent-notify");
const { activateTab } = await import("./store");
const { createEmptyDoc } = await import("@sqraft/core");

function openTab(file: { path?: string; name?: string } = {}): string {
  const tab = createDocTab(createEmptyDoc(), file);
  activateTab(tab.id);
  return tab.id;
}

function ok(content: string, toolCalls: AiChatResult extends infer _ ? Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> : never = [], usage: { promptTokens: number | null; completionTokens: number | null } | null = null): AiChatResult {
  return {
    ok: true,
    message: { content, reasoning: "", toolCalls, finishReason: toolCalls.length ? "tool_calls" : "stop", usage },
  };
}

beforeEach(() => {
  runTool.mockReset();
  streamHandlers.clear();
  stateHandlers.clear();
  savedState = testState();
  aiUi.loaded = false;
  aiUi.state = null;
  clearAgentUnread();
  for (const id of Object.keys(conversationMap)) delete conversationMap[id];
  (window.sqraft.ai as unknown as { readWorkspaceFile: unknown }).readWorkspaceFile = vi.fn(async () => ({
    ok: false,
    error: "文件不存在",
  }));
  (window.sqraft.ai as unknown as { extractAttachment: unknown }).extractAttachment = vi.fn(async () => ({
    ok: false,
    code: "unreadable",
    error: "无法解析",
  }));
  (window.sqraft.ai as unknown as { readWorkspaceAttachment: unknown }).readWorkspaceAttachment = vi.fn(
    async () => ({ ok: false, code: "unreadable", error: "无法读取" }),
  );
  toastUi.visible = false;
  toastUi.message = "";
});

describe("内置 Agent 执行循环", () => {
  it("多轮工具调用、一步撤销由执行器负责，历史包含工具结果", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return ok("", [{ id: "call_1", type: "function", function: { name: "create_node", arguments: "{\"kind\":\"rect\"}" } }]);
      }
      return ok("完成了");
    };
    runTool.mockResolvedValue({ ok: true, value: JSON.stringify({ ok: true, nodeId: "n1" }) });
    const sent = await sendAgentMessage(tabId, "加一个矩形");
    expect(sent).toBe(true);
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(runTool.mock.calls[0][1]).toBe("create_node");
    expect(runTool.mock.calls[0][2]).toMatchObject({ kind: "rect" });
    expect(requests).toHaveLength(2);
    expect(requests[1]!.messages.some((m) => m.role === "tool" && m.tool_call_id === "call_1")).toBe(true);
    expect(requests[1]!.tools.length).toBeGreaterThan(0);
    expect(conv.turns.filter((turn) => turn.role === "assistant")).toHaveLength(2);
    expect(conv.status).toBe("idle");
    expect(conv.running).toBe(false);
  });

  it("内置 Agent 的工具清单包含只给 Agent 的本地文件工具", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("好");
    };
    await sendAgentMessage(tabId, "看看");
    const names = requests[0]!.tools.map((tool) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(["list_files", "read_file", "write_file"]));
  });

  it("自动注入同目录 design.md 为只读设计规范", async () => {
    applyAiState(savedState);
    const tabId = openTab({ path: "/tmp/sqraft-project/doc.sqraft", name: "doc.sqraft" });
    const read = vi.fn(async () => ({
      ok: true,
      path: "design.md",
      content: "# Design rules\n- primary #3366ff",
      startLine: 1,
      endLine: 2,
      totalLines: 2,
      truncated: false,
      mtimeMs: 1,
    }));
    (window.sqraft.ai as unknown as { readWorkspaceFile: typeof read }).readWorkspaceFile = read;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到设计规范");
    };
    await sendAgentMessage(tabId, "按设计规范改一下");
    expect(read).toHaveBeenCalledWith({ root: "/tmp/sqraft-project", path: "design.md", full: true });
    const system = requests[0]!.messages[0];
    expect(system.role).toBe("system");
    expect(system.content).toContain("# Design rules");
    expect(system.content).toContain("Design spec: design.md");
  });

  it("较大的 design.md（超过 16k 字符）在模型上下文充足时完整注入、不截断", async () => {
    applyAiState(savedState);
    const tabId = openTab({ path: "/tmp/sqraft-project/doc.sqraft", name: "doc.sqraft" });
    const content = `# Spec\n${"A".repeat(20_000)}\nEND_MARKER`;
    const read = vi.fn(async () => ({
      ok: true,
      path: "design.md",
      content,
      startLine: 1,
      endLine: 3,
      totalLines: 3,
      truncated: false,
      mtimeMs: 1,
    }));
    (window.sqraft.ai as unknown as { readWorkspaceFile: typeof read }).readWorkspaceFile = read;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到");
    };
    await sendAgentMessage(tabId, "按完整规范改");
    const system = requests[0]!.messages[0];
    expect(system.role).toBe("system");
    expect(system.content).toContain("A".repeat(20_000));
    expect(system.content).toContain("END_MARKER");
    expect(system.content).not.toContain("design.md truncated");
    expect(designSpecUi[tabId]).toMatchObject({ loaded: true, truncated: false, totalChars: content.length });
  });

  it("design.md 超出模型上下文预算时才动态截断，并标记超出上下文", async () => {
    savedState = testState([
      {
        key: "opencode-go::vision",
        providerId: "opencode-go",
        providerName: "OpenCode Go",
        id: "vision",
        name: "Vision",
        vision: true,
        toolCall: true,
        contextWindow: 4000,
        maxOutput: 500,
      },
    ]);
    applyAiState(savedState);
    const tabId = openTab({ path: "/tmp/sqraft-project/doc.sqraft", name: "doc.sqraft" });
    const content = "B".repeat(50_000);
    const read = vi.fn(async () => ({
      ok: true,
      path: "design.md",
      content,
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      truncated: false,
      mtimeMs: 1,
    }));
    (window.sqraft.ai as unknown as { readWorkspaceFile: typeof read }).readWorkspaceFile = read;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到");
    };
    await sendAgentMessage(tabId, "按规范改");
    const system = requests[0]!.messages[0];
    expect(system.role).toBe("system");
    expect(system.content).toContain("Design spec: design.md (truncated to");
    expect(system.content).toContain("[design.md truncated to fit the current model context");
    expect(system.content).not.toContain("B".repeat(50_000));
    const state = designSpecUi[tabId]!;
    expect(state.truncated).toBe(true);
    expect(state.totalChars).toBe(50_000);
    expect(state.injectedChars).toBeGreaterThan(0);
    expect(state.injectedChars!).toBeLessThan(50_000);
  });

  it("文本附件在发送时自动带入请求，后续轮次不重复注入，用户消息记录附件清单", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    await attachAgentFiles(tabId, [new File(["PRD 需求：卡片更透气"], "prd.md", { type: "text/markdown" })]);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到附件");
    };
    expect(await sendAgentMessage(tabId, "请总结附件")).toBe(true);
    const firstUser = requests[0]!.messages.find((message) => message.role === "user");
    const firstContent = typeof firstUser?.content === "string" ? firstUser.content : JSON.stringify(firstUser?.content);
    expect(firstContent).toContain("PRD 需求：卡片更透气");
    expect(firstContent).toContain("--- File: prd.md (text) ---");
    expect(conv.turns.find((turn) => turn.role === "user")?.files?.[0]).toMatchObject({
      name: "prd.md",
      kind: "text",
    });
    expect(filesForTab(tabId)[0]?.injected).toBe(true);
    expect(visibleFileAttachmentsForTab(tabId)).toHaveLength(0);
    expect(pendingAttachmentsForTab(tabId)).toHaveLength(0);

    expect(await sendAgentMessage(tabId, "继续")).toBe(true);
    const secondMessages = requests[1]!.messages;
    const lastUser = [...secondMessages].reverse().find((message) => message.role === "user");
    expect(JSON.stringify(lastUser?.content)).not.toContain("Attached files");
    // 历史里仍保留首次注入，只出现一次
    expect(JSON.stringify(secondMessages).split("PRD 需求：卡片更透气").length - 1).toBe(1);
  });

  it("节点上下文按消息快照：仅节点 id 进入模型上下文，消息记录保存名称/类型/ id，system prompt 不带实时 Selection", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到节点");
    };
    const node = { id: "node_card", name: "卡片", type: "rectangle" };
    expect(await sendAgentMessage(tabId, "把颜色改成主色", [], node)).toBe(true);
    const system = requests[0]!.messages[0]!;
    const systemText = String(system.content);
    expect(systemText).not.toContain("- Selection:");
    expect(systemText).toContain("Do exactly what the user requested");
    expect(systemText).toContain("<selected_node_context>");
    expect(systemText).toContain("do not call get_selection");
    expect(systemText).toContain("do not call app_state");
    expect(systemText).toContain("never screenshot/read back simple edits to self-check");
    expect(systemText).toContain("stop once done");
    const firstUser = requests[0]!.messages.find((message) => message.role === "user");
    const firstContent =
      typeof firstUser?.content === "string" ? firstUser.content : JSON.stringify(firstUser?.content);
    expect(firstContent).toContain("<selected_node_context>");
    expect(firstContent).toContain("node_id: node_card");
    expect(firstContent).not.toContain("卡片");
    const turn = conv.turns.find((item) => item.role === "user");
    expect(turn && turn.role === "user" ? turn.node : undefined).toEqual(node);
    expect(conv.nodeContextDismissed).toBe(true);

    // 下一条消息不带节点上下文时不附加节点块，也不再到 system prompt 泄露实时选区
    requests.length = 0;
    expect(await sendAgentMessage(tabId, "继续")).toBe(true);
    const nextUser = requests[0]!.messages.filter((message) => message.role === "user").at(-1);
    expect(JSON.stringify(nextUser?.content)).not.toContain("<selected_node_context>");
    expect(String(requests[0]!.messages[0]!.content)).not.toContain("- Selection:");
  });

  it("入队消息快照节点上下文，执行队列项时注入对应节点 id", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("队列完成"));
    };
    const node = { id: "node_queued", name: "按钮", type: "rectangle" };
    const pending = sendAgentMessage(tabId, "第一条");
    expect(enqueueAgentMessage(tabId, "改这个按钮", [], node)).toBe(true);
    expect(conv.queue[0]?.node).toEqual(node);
    expect(conv.nodeContextDismissed).toBe(true);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.(ok("第一条完成"));
    await pending;
    expect(requests).toHaveLength(2);
    const secondUser = requests[1]!.messages.filter((message) => message.role === "user").at(-1);
    expect(JSON.stringify(secondUser?.content)).toContain("node_id: node_queued");
    const turns = conv.turns.filter((item) => item.role === "user");
    expect(turns[1]?.role === "user" ? turns[1].node : undefined).toEqual(node);
  });

  it("Word / PPT / PDF 解析结果自动带入请求，且支持只发附件不写文字", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    (window.sqraft.ai as unknown as { extractAttachment: unknown }).extractAttachment = vi.fn(async () => ({
      ok: true,
      kind: "pdf",
      content: "PDF 第一页正文",
      pages: 2,
      truncated: false,
    }));
    await attachAgentFiles(tabId, [
      new File([new Uint8Array([1, 2, 3])], "brief.pdf", { type: "application/pdf" }),
    ]);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("看完了");
    };
    expect(await sendAgentMessage(tabId, "")).toBe(true);
    const user = requests[0]!.messages.find((message) => message.role === "user");
    const content = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
    expect(content).toContain("--- File: brief.pdf (pdf, 2 pages) ---");
    expect(content).toContain("PDF 第一页正文");
    expect(conv.turns.find((turn) => turn.role === "user")?.files?.[0]).toMatchObject({
      name: "brief.pdf",
      kind: "pdf",
      pages: 2,
    });
  });

  it("新会话清空会话附件", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    await attachAgentFiles(tabId, [new File(["abc"], "prd.md", { type: "text/markdown" })]);
    expect(filesForTab(tabId)).toHaveLength(1);
    newConversationForTab(tabId);
    expect(filesForTab(tabId)).toHaveLength(0);
    clearAgentFiles(tabId);
  });

  it("纯文本模型截图强制 format=text；视觉模型把截图转成 user 图片消息", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let step = 0;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      step += 1;
      if (step === 1) {
        return ok("", [{ id: "s1", type: "function", function: { name: "screenshot", arguments: "{}" } }]);
      }
      return ok("看过了");
    };
    runTool.mockResolvedValue({ ok: true, value: JSON.stringify({ ok: true, image: "data:image/png;base64,AAAA" }) });
    await sendAgentMessage(tabId, "检查画面");
    expect(runTool.mock.calls[0][2].format).toBeUndefined();
    // 视觉模型：tool 消息是占位，紧随一条 user 图片消息
    const second = requests[1]!;
    expect(second.messages.some((m) => m.role === "tool" && typeof m.content === "string" && m.content.includes("attached"))).toBe(true);
    expect(
      second.messages.some(
        (m) =>
          m.role === "user" &&
          Array.isArray(m.content) &&
          m.content.some((part) => part.type === "image_url" && part.image_url.url.startsWith("data:image/png")),
      ),
    ).toBe(true);

    // 切到纯文本模型：第二次请求的截图参数被强制为 text
    conv.modelId = "opencode-go::text";
    step = 0;
    requests.length = 0;
    runTool.mockReset();
    runTool.mockResolvedValue({ ok: true, value: JSON.stringify({ ok: true, text: "view" }) });
    chatHandler = async (request) => {
      requests.push(request);
      step += 1;
      if (step === 1) {
        return ok("", [{ id: "s2", type: "function", function: { name: "screenshot", arguments: "{\"format\":\"image\"}" } }]);
      }
      return ok("文本视图");
    };
    await sendAgentMessage(tabId, "再看看");
    expect(runTool.mock.calls[0][2]).toMatchObject({ format: "text" });
  });

  it("历史含图片切到纯文本模型时请求里替换为文字占位", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到图片");
    };
    await sendAgentMessage(tabId, "看图", [
      { id: "img1", dataUrl: "data:image/png;base64,AAAA", mime: "image/png", name: "a.png", width: 10, height: 10 },
    ]);
    expect(JSON.stringify(requests[0])).toContain("image_url");
    conv.modelId = "opencode-go::text";
    await sendAgentMessage(tabId, "继续看");
    const last = JSON.stringify(requests[1]);
    expect(last).not.toContain("image_url");
    expect(last).toContain("Image omitted");
  });

  it("超过窗口 70% 的早期工具结果被压缩，并插入提示", async () => {
    savedState = testState([
      {
        key: "opencode-go::vision",
        providerId: "opencode-go",
        providerName: "OpenCode Go",
        id: "vision",
        name: "Vision",
        vision: true,
        toolCall: true,
        contextWindow: 3000,
        maxOutput: 100,
      },
    ]);
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let round = 0;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      round += 1;
      if (round === 1) return ok("", [{ id: "c1", type: "function", function: { name: "read_document", arguments: "{}" } }], { promptTokens: 100, completionTokens: 10 });
      if (round === 2) return ok("", [{ id: "c2", type: "function", function: { name: "read_document", arguments: "{}" } }], { promptTokens: 200, completionTokens: 10 });
      return ok("done", [], { promptTokens: 300, completionTokens: 10 });
    };
    runTool.mockResolvedValue({ ok: true, value: "x".repeat(5000) });
    await sendAgentMessage(tabId, "读一下");
    expect(conv.compressed).toBe(true);
    expect(conv.turns.some((turn) => turn.role === "notice")).toBe(true);
    const last = requests.at(-1)!;
    expect(last.messages.some((m) => m.role === "tool" && m.content === "[Earlier tool result compacted]")).toBe(true);
  });

  it("多轮大附件超过上下文阈值时压缩旧附件区块，保留最近一条与用户正文", async () => {
    savedState = testState([
      {
        key: "opencode-go::vision",
        providerId: "opencode-go",
        providerName: "OpenCode Go",
        id: "vision",
        name: "Vision",
        vision: true,
        toolCall: true,
        contextWindow: 8000,
        maxOutput: 100,
      },
    ]);
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      return ok("收到");
    };
    await attachAgentFiles(tabId, [new File(["A".repeat(5000)], "first.md", { type: "text/markdown" })]);
    await sendAgentMessage(tabId, "第一轮");
    expect(conv.compressed).toBe(false);

    await attachAgentFiles(tabId, [new File(["B".repeat(5000)], "second.md", { type: "text/markdown" })]);
    await sendAgentMessage(tabId, "第二轮");
    expect(conv.compressed).toBe(true);
    expect(conv.turns.some((turn) => turn.role === "notice")).toBe(true);

    const second = requests[1]!;
    const serialized = JSON.stringify(second.messages);
    expect(serialized).not.toContain("A".repeat(4000));
    expect(serialized).toContain("B".repeat(4000));
    expect(serialized).toContain("[Earlier attachment content compacted: first.md (text)");
    expect(serialized.split("=== Attached files").length - 1).toBe(1);
    // 用户原始文字与文件引用仍在
    expect(serialized).toContain("第一轮");
    expect(serialized).toContain("第二轮");
  });

  it("停止后保留已完成步骤可继续，不重复用户消息", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let call = 0;
    const requests: AiChatRequest[] = [];
    chatHandler = async (request) => {
      requests.push(request);
      call += 1;
      if (call === 1) return { ok: false, code: "cancelled", status: null, detail: null };
      return ok("续上了");
    };
    await sendAgentMessage(tabId, "继续测试");
    expect(conv.status).toBe("stopped");
    expect(conv.canContinue).toBe(true);
    expect(requests).toHaveLength(1);
    await continueAgent(tabId);
    expect(conv.status).toBe("idle");
    expect(requests).toHaveLength(2);
    const userMessages = requests[1]!.messages.filter((m) => m.role === "user");
    expect(userMessages.filter((m) => m.content === "继续测试")).toHaveLength(1);
    expect(conv.turns.filter((turn) => turn.role === "assistant")).toHaveLength(1);
  });

  it("切到别的标签时后台继续运行，工具仍作用于原标签会话", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("后台完成了"));
    };
    runTool.mockResolvedValue({ ok: true, value: JSON.stringify({ ok: true, nodeId: "n1" }) });
    const pending = sendAgentMessage(tabId, "后台改一下");
    const other = createDocTab(createEmptyDoc());
    activateTab(other.id);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.(
      ok("", [{ id: "call_bg", type: "function", function: { name: "create_node", arguments: "{\"kind\":\"rect\"}" } }]),
    );
    await pending;
    expect(conversationMap[tabId]).toBe(conv);
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(runTool.mock.calls[0][0]?.id).toBe(tabId);
    expect(requests).toHaveLength(2);
    expect(conv.status).toBe("idle");
    expect(conv.running).toBe(false);
    expect(conv.turns.some((turn) => turn.role === "assistant" && turn.text === "后台完成了")).toBe(true);
  });

  it("运行中入队：当前轮完成后自动发送队首（含图片）并清空队列", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("队列消息完成"));
    };
    const pending = sendAgentMessage(tabId, "第一条");
    expect(conv.running).toBe(true);
    const image = {
      id: "att_q",
      dataUrl: "data:image/png;base64,AAAA",
      mime: "image/png",
      name: "ref.png",
      width: 10,
      height: 10,
    };
    expect(enqueueAgentMessage(tabId, "第二条", [image])).toBe(true);
    expect(conv.queue).toHaveLength(1);
    expect(conv.queue[0]?.text).toBe("第二条");
    (resolveFirst as ((value: AiChatResult) => void) | null)?.(ok("第一条完成"));
    await pending;
    expect(requests).toHaveLength(2);
    const secondLast = requests[1]!.messages.filter((m) => m.role === "user").at(-1);
    expect(Array.isArray(secondLast?.content)).toBe(true);
    expect(JSON.stringify(secondLast?.content)).toContain("image_url");
    expect(conv.queue).toHaveLength(0);
    expect(conv.turns.filter((turn) => turn.role === "user").map((turn) => turn.text)).toEqual(["第一条", "第二条"]);
    expect(conv.status).toBe("idle");
  });

  it("运行中入队带文件附件：入队即隐藏并保存快照，执行时只注入该队列项文件", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("队列消息完成"));
    };
    const pending = sendAgentMessage(tabId, "第一条");
    expect(conv.running).toBe(true);
    await attachAgentFiles(tabId, [
      new File(["QUEUED 内容"], "queued.md", { type: "text/markdown" }),
    ]);
    expect(visibleFileAttachmentsForTab(tabId).map((file) => file.name)).toEqual(["queued.md"]);
    expect(enqueueAgentMessage(tabId, "第二条")).toBe(true);
    expect(conv.queue).toHaveLength(1);
    const queueId = conv.queue[0]!.id;
    expect(conv.queue[0]!.files.map((file) => file.name)).toEqual(["queued.md"]);
    expect(filesForTab(tabId).find((file) => file.name === "queued.md")?.queuedFor).toBe(queueId);
    expect(visibleFileAttachmentsForTab(tabId)).toHaveLength(0);
    expect(pendingAttachmentsForTab(tabId)).toHaveLength(0);

    // 队列等待期间为下一草稿新增附件：显示但不会混入正在排队的消息
    await attachAgentFiles(tabId, [new File(["DRAFT 内容"], "draft.md", { type: "text/markdown" })]);
    expect(visibleFileAttachmentsForTab(tabId).map((file) => file.name)).toEqual(["draft.md"]);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.(ok("第一条完成"));
    await pending;
    expect(requests).toHaveLength(2);
    const secondUser = requests[1]!.messages.filter((message) => message.role === "user").at(-1);
    const secondContent =
      typeof secondUser?.content === "string" ? secondUser.content : JSON.stringify(secondUser?.content);
    expect(secondContent).toContain("QUEUED 内容");
    expect(secondContent).not.toContain("DRAFT 内容");
    const secondTurn = conv.turns.filter((turn) => turn.role === "user")[1] as
      | { files?: Array<{ name: string }> }
      | undefined;
    expect(secondTurn?.files?.map((file) => file.name)).toEqual(["queued.md"]);
    const queuedEntry = filesForTab(tabId).find((file) => file.name === "queued.md");
    expect(queuedEntry).toMatchObject({ injected: true });
    expect(queuedEntry?.queuedFor).toBeUndefined();
    expect(visibleFileAttachmentsForTab(tabId).map((file) => file.name)).toEqual(["draft.md"]);
  });

  it("移除队列项 / 清空队列 / 停止会丢弃对应已入队文件附件", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveFirst = resolve;
      });
    const pending = sendAgentMessage(tabId, "第一条");
    await attachAgentFiles(tabId, [new File(["去掉"], "remove.md", { type: "text/markdown" })]);
    expect(enqueueAgentMessage(tabId, "移除项")).toBe(true);
    removeQueuedMessage(tabId, conv.queue[0]!.id);
    expect(filesForTab(tabId).some((file) => file.name === "remove.md")).toBe(false);

    await attachAgentFiles(tabId, [new File(["清空"], "clear.md", { type: "text/markdown" })]);
    expect(enqueueAgentMessage(tabId, "清空项")).toBe(true);
    clearQueue(tabId);
    expect(filesForTab(tabId).some((file) => file.name === "clear.md")).toBe(false);

    await attachAgentFiles(tabId, [new File(["停止"], "stop.md", { type: "text/markdown" })]);
    expect(enqueueAgentMessage(tabId, "停止项")).toBe(true);
    stopAgent(tabId);
    expect(conv.queue).toHaveLength(0);
    expect(filesForTab(tabId).some((file) => file.name === "stop.md")).toBe(false);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.({
      ok: false,
      code: "cancelled",
      status: null,
      detail: null,
    });
    await pending;
    expect(conv.status).toBe("stopped");
  });

  it("停止是停止全部：中止当前轮并清空队列，不再发送队首", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("不应该发送"));
    };
    const pending = sendAgentMessage(tabId, "会停掉的");
    expect(enqueueAgentMessage(tabId, "排队第二步")).toBe(true);
    expect(enqueueAgentMessage(tabId, "排队第三步")).toBe(true);
    stopAgent(tabId);
    expect(conv.queue).toHaveLength(0);
    expect(conv.queuePaused).toBe(false);
    // 停止收口期间不允许继续入队
    expect(enqueueAgentMessage(tabId, "停止中输入")).toBe(false);
    expect(conv.queue).toHaveLength(0);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.({ ok: false, code: "cancelled", status: null, detail: null });
    await pending;
    expect(requests).toHaveLength(1);
    expect(conv.queue).toHaveLength(0);
    expect(conv.queuePaused).toBe(false);
    expect(conv.status).toBe("stopped");
    expect(conv.canContinue).toBe(true);
    expect(conv.turns.filter((turn) => turn.role === "user").map((turn) => turn.text)).toEqual(["会停掉的"]);
  });

  it("自动消费队列的过程中停止，也会清空剩余队列且不再发送", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const resolvers: Array<(value: AiChatResult) => void> = [];
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      return new Promise<AiChatResult>((resolve) => resolvers.push(resolve));
    };
    const pending = sendAgentMessage(tabId, "第一条");
    expect(enqueueAgentMessage(tabId, "第二条")).toBe(true);
    expect(enqueueAgentMessage(tabId, "第三条")).toBe(true);
    resolvers[0]!(ok("第一条完成"));
    for (let i = 0; i < 5 && requests.length < 2; i += 1) await Promise.resolve();
    expect(requests).toHaveLength(2);
    expect(enqueueAgentMessage(tabId, "第四条")).toBe(true);
    stopAgent(tabId);
    expect(conv.queue).toHaveLength(0);
    resolvers[1]!({ ok: false, code: "cancelled", status: null, detail: null });
    await pending;
    expect(requests).toHaveLength(2);
    expect(conv.queue).toHaveLength(0);
    expect(conv.status).toBe("stopped");
    expect(conv.turns.filter((turn) => turn.role === "user").map((turn) => turn.text)).toEqual(["第一条", "第二条"]);
  });

  it("出错保留并暂停队列，重试成功后自动恢复消费", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    const requests: AiChatRequest[] = [];
    chatHandler = (request) => {
      requests.push(request);
      if (requests.length === 1) {
        return new Promise<AiChatResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok("完成"));
    };
    const pending = sendAgentMessage(tabId, "第一条");
    await attachAgentFiles(tabId, [new File(["暂停附件"], "paused.md", { type: "text/markdown" })]);
    expect(enqueueAgentMessage(tabId, "排队的第二条")).toBe(true);
    const queuedId = conv.queue[0]!.id;
    (resolveFirst as ((value: AiChatResult) => void) | null)?.({
      ok: false,
      code: "server",
      status: 500,
      detail: "busy",
    });
    await pending;
    expect(conv.status).toBe("error");
    expect(conv.canRetry).toBe(true);
    expect(conv.queue).toHaveLength(1);
    expect(conv.queuePaused).toBe(true);
    expect(requests).toHaveLength(1);
    expect(conv.queue[0]!.files.map((file) => file.name)).toEqual(["paused.md"]);
    expect(filesForTab(tabId).find((file) => file.name === "paused.md")?.queuedFor).toBe(queuedId);
    expect(visibleFileAttachmentsForTab(tabId)).toHaveLength(0);
    await retryAgent(tabId);
    expect(requests).toHaveLength(3);
    expect(conv.queue).toHaveLength(0);
    expect(conv.queuePaused).toBe(false);
    expect(conv.status).toBe("idle");
    const lastUser = requests[2]!.messages.filter((message) => message.role === "user").at(-1);
    expect(JSON.stringify(lastUser?.content)).toContain("暂停附件");
    expect(filesForTab(tabId).find((file) => file.name === "paused.md")).toMatchObject({ injected: true });
    expect(filesForTab(tabId).find((file) => file.name === "paused.md")?.queuedFor).toBeUndefined();
  });

  it("队列上限、单条移除、清空与新会话清理", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveFirst: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveFirst = resolve;
      });
    const pending = sendAgentMessage(tabId, "运行中");
    for (let i = 0; i < 12; i += 1) {
      expect(enqueueAgentMessage(tabId, `队列 ${i}`)).toBe(true);
    }
    expect(enqueueAgentMessage(tabId, "超出的")).toBe(false);
    expect(conv.queue).toHaveLength(12);
    removeQueuedMessage(tabId, conv.queue[0]!.id);
    expect(conv.queue).toHaveLength(11);
    clearQueue(tabId);
    expect(conv.queue).toHaveLength(0);
    (resolveFirst as ((value: AiChatResult) => void) | null)?.(ok("完成"));
    await pending;
    expect(conv.queue).toHaveLength(0);
    expect(conv.status).toBe("idle");
  });

  it("运行中不允许新建会话；停止后可以新建", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    let resolveChat: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveChat = resolve;
      });
    const pending = sendAgentMessage(tabId, "运行中");
    expect(conv.running).toBe(true);
    newConversationForTab(tabId);
    expect(conversationMap[tabId]).toBe(conv);
    expect(conv.running).toBe(true);
    stopAgent(tabId);
    (resolveChat as ((value: AiChatResult) => void) | null)?.({ ok: false, code: "cancelled", status: null, detail: null });
    await pending;
    newConversationForTab(tabId);
    expect(conversationMap[tabId]).not.toBe(conv);
    expect(conversationMap[tabId]?.turns).toHaveLength(0);
  });

  it("stopAgent 中止运行并标记可继续", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    const conv = ensureConversation(tabId);
    const deferred: { resolve: ((value: AiChatResult) => void) | null } = { resolve: null };
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        deferred.resolve = resolve;
      });
    const pending = sendAgentMessage(tabId, "停一下");
    expect(conv.running).toBe(true);
    stopAgent(tabId);
    expect(window.sqraft.ai.abort).toHaveBeenCalled();
    const resolveChat = deferred.resolve as ((value: AiChatResult) => void) | null;
    resolveChat?.({ ok: false, code: "cancelled", status: null, detail: null });
    await pending;
    expect(conv.status).toBe("stopped");
    expect(conv.canContinue).toBe(true);
  });

  it("完成提醒：正在看当前会话不标未读；切标签后完成标未读；主动停止不提醒", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    ensureConversation(tabId);
    chatHandler = async () => ok("完成了");
    await sendAgentMessage(tabId, "做点事");
    expect(hasUnreadAgent()).toBe(false);

    let resolveChat: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveChat = resolve;
      });
    const pending = sendAgentMessage(tabId, "后台做");
    const other = createDocTab(createEmptyDoc());
    activateTab(other.id);
    (resolveChat as ((value: AiChatResult) => void) | null)?.(ok("后台完成"));
    await pending;
    expect(agentNotifyUi.unread[tabId]).toBe("done");
    clearAgentUnread(tabId);

    let resolveStop: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveStop = resolve;
      });
    const pendingStop = sendAgentMessage(tabId, "停掉");
    stopAgent(tabId);
    (resolveStop as ((value: AiChatResult) => void) | null)?.({
      ok: false,
      code: "cancelled",
      status: null,
      detail: null,
    });
    await pendingStop;
    expect(hasUnreadAgent()).toBe(false);
  });

  it("完成提醒：隐藏标签出错也标未读（error）", async () => {
    applyAiState(savedState);
    const tabId = openTab();
    ensureConversation(tabId);
    const other = createDocTab(createEmptyDoc());
    let resolveChat: ((value: AiChatResult) => void) | null = null;
    chatHandler = () =>
      new Promise<AiChatResult>((resolve) => {
        resolveChat = resolve;
      });
    const pending = sendAgentMessage(tabId, "后台出错");
    activateTab(other.id);
    (resolveChat as ((value: AiChatResult) => void) | null)?.({
      ok: false,
      code: "auth",
      status: 401,
      detail: null,
    });
    await pending;
    expect(agentNotifyUi.unread[tabId]).toBe("error");
  });
});

describe("输入坞 @ 选择工作区图片的同步校验与结果", () => {
  it("纯文本模型拒绝并提示；视觉模型按 4 张上限与 20MB 原始大小校验", () => {
    toastUi.visible = false;
    toastUi.message = "";
    applyAiState(testState(testModels(), "opencode-go::text"));
    const textTab = openTab();
    ensureConversation(textTab);
    expect(validateWorkspaceImage(textTab, 100)).toBe(false);
    expect(toastUi.message).toContain("仅支持文本");

    applyAiState(testState());
    const visionTab = openTab();
    const conv = ensureConversation(visionTab);
    expect(validateWorkspaceImage(visionTab, 100)).toBe(true);
    expect(validateWorkspaceImage(visionTab, MAX_AI_DOCUMENT_BYTES + 1)).toBe(false);
    expect(toastUi.message).toContain("20MB");
    conv.attachments.push(
      { id: "a1", dataUrl: "", mime: "image/png", name: "1", width: 1, height: 1 },
      { id: "a2", dataUrl: "", mime: "image/png", name: "2", width: 1, height: 1 },
      { id: "a3", dataUrl: "", mime: "image/png", name: "3", width: 1, height: 1 },
      { id: "a4", dataUrl: "", mime: "image/png", name: "4", width: 1, height: 1 },
    );
    toastUi.message = "";
    expect(validateWorkspaceImage(visionTab, 100)).toBe(false);
    expect(toastUi.message).toContain("4");
  });

  it("图片读取失败 / 无法识别字节返回失败态并提示；token 取消后不提示", async () => {
    applyAiState(testState());
    const tab = openTab();
    ensureConversation(tab);
    const read = (window.sqraft.ai as unknown as { readWorkspaceAttachment: ReturnType<typeof vi.fn> })
      .readWorkspaceAttachment;
    read.mockResolvedValueOnce({ ok: false, code: "too_large", error: "图片文件超过 20MB 上限" });
    const tooLarge = await attachWorkspaceImage(tab, "/tmp/project", { path: "big.png", size: 100 });
    expect(tooLarge).toMatchObject({ ok: false, cancelled: false, code: "too_large" });
    expect(toastUi.message).toContain("20MB");

    toastUi.visible = false;
    toastUi.message = "";
    read.mockResolvedValueOnce({ ok: true, kind: "image", bytes: new Uint8Array([1, 2, 3]), size: 3 });
    const badBytes = await attachWorkspaceImage(tab, "/tmp/project", { path: "bad.png", size: 3 });
    expect(badBytes).toMatchObject({ ok: false, cancelled: false, code: "unreadable" });
    expect(toastUi.visible).toBe(true);

    toastUi.visible = false;
    toastUi.message = "";
    let resolveRead: ((value: {
      ok: false;
      code: "unreadable";
      error: string;
    }) => void) | null = null;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    let cancelled = false;
    const pending = attachWorkspaceImage(
      tab,
      "/tmp/project",
      { path: "slow.png", size: 3 },
      { id: "att_slow", isCancelled: () => cancelled },
    );
    cancelled = true;
    resolveRead!({ ok: false, code: "unreadable", error: "读失败" });
    await expect(pending).resolves.toEqual({ ok: false, cancelled: true });
    expect(toastUi.visible).toBe(false);
    expect(toastUi.message).toBe("");
  });
});
