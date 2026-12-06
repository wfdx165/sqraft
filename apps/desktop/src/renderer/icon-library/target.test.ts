import { describe, expect, it } from "vitest";
import { createDocWithPage, createNode, defaultLayoutSpec, firstPageId, type DocNode } from "@sqraft/core";
import { iconContainerOf, iconPageOf, instanceAncestorOf, placeIcon } from "./target";

const doc = createDocWithPage("P");
const page = doc.nodes[firstPageId(doc)!]!;

function add(node: DocNode): DocNode {
  doc.nodes[node.id] = node;
  page.children.push(node.id);
  return node;
}

const card = add(createNode("frame", { name: "Card", parentId: page.id, width: 200, height: 100 }));
const child = createNode("rect", { parentId: card.id });
card.children = [child.id];
doc.nodes[child.id] = child;

const iconFrame = add(createNode("frame", { name: "icon/search", parentId: page.id, width: 24, height: 24 }));
const iconPath = createNode("path", { parentId: iconFrame.id });
iconFrame.children = [iconPath.id];
doc.nodes[iconPath.id] = iconPath;

const locked = add(createNode("frame", { name: "Locked", parentId: page.id, locked: true }));
const layout = add(
  createNode("frame", { name: "Layout", parentId: page.id, width: 200, height: 100, layout: defaultLayoutSpec() }),
);

const instance = add(createNode("instance", { parentId: page.id, componentId: "c1" }));
const inner = createNode("frame", { parentId: instance.id });
instance.children = [inner.id];
doc.nodes[inner.id] = inner;

describe("图标落点判定", () => {
  it("选中的子节点找到最近的容器", () => {
    expect(iconContainerOf(doc, child.id)?.id).toBe(card.id);
    expect(iconContainerOf(doc, card.id)?.id).toBe(card.id);
  });

  it("跳过图标自己的 frame 和锁定节点", () => {
    expect(iconContainerOf(doc, iconPath.id)).toBeNull();
    expect(iconContainerOf(doc, locked.id)).toBeNull();
    expect(iconContainerOf(doc, null)).toBeNull();
  });

  it("节点所属页面", () => {
    expect(iconPageOf(doc, child)?.id).toBe(page.id);
    expect(iconPageOf(doc, iconFrame)?.id).toBe(page.id);
  });

  it("识别实例内部的节点", () => {
    expect(instanceAncestorOf(doc, inner.id)).toBe(instance.id);
    expect(instanceAncestorOf(doc, child.id)).toBeNull();
  });

  it("自动布局容器交给布局，自由容器按落点或居中", () => {
    expect(placeIcon(layout, 24, { x: 5, y: 5 })).toEqual({ x: 0, y: 0 });
    expect(placeIcon(card, 24, { x: 5, y: 5 })).toEqual({ x: 0, y: 0 });
    expect(placeIcon(card, 24, { x: 100, y: 50 })).toEqual({ x: 88, y: 38 });
    expect(placeIcon(card, 24, null)).toEqual({ x: 88, y: 38 });
  });
});
