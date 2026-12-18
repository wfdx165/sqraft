import { describe, expect, it, vi } from "vitest";

const { fromPartition, fakeSession } = vi.hoisted(() => {
  const fake = { id: "net-session" };
  return {
    fakeSession: fake,
    fromPartition: vi.fn((_partition: string, _options?: { cache?: boolean }) => fake),
  };
});

vi.mock("electron", () => ({ session: { fromPartition } }));

import { NET_PARTITION, netSession } from "./http-session";

describe("出网无缓存 session", () => {
  it("首次创建时关闭缓存并复用同一实例", () => {
    const first = netSession();
    const second = netSession();
    expect(first).toBe(fakeSession);
    expect(second).toBe(first);
    expect(fromPartition).toHaveBeenCalledTimes(1);
    expect(fromPartition).toHaveBeenCalledWith(NET_PARTITION, { cache: false });
    expect(NET_PARTITION).toBe("sqraft-http");
  });
});
