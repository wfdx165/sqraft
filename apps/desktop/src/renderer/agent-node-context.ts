/** 选中节点上下文：只取选区最后一个节点（多选静默取最后选中），节点被删除返回 null。 */
import type { AgentNodeContext } from "./agent";

export interface AgentNodeContextSource {
  id: string;
  name: string;
  type: string;
}

export function selectedAgentNode(
  nodes: Readonly<Record<string, AgentNodeContextSource | undefined>>,
  selection: readonly string[],
): AgentNodeContext | null {
  const id = selection.at(-1);
  if (!id) return null;
  const node = nodes[id];
  if (!node) return null;
  return { id: node.id, name: node.name, type: node.type };
}
