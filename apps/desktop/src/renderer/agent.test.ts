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
const { activateTab } = await import("./store");
const { createEmptyDoc } = await import("@sqraft/core");

function openTab(): string {
  const tab = createDocTab(createEmptyDoc());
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
  for (const id of Object.keys(conversationMap)) delete conversationMap[id];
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
    expect(enqueueAgentMessage(tabId, "排队的第二条")).toBe(true);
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
    await retryAgent(tabId);
    expect(requests).toHaveLength(3);
    expect(conv.queue).toHaveLength(0);
    expect(conv.queuePaused).toBe(false);
    expect(conv.status).toBe("idle");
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
});
