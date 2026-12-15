/**
 * 渲染层单测的默认账号状态：多数既有用例直接操作 docStore 造数据，
 * 这里默认当作已登录可编辑；只读 / 锁定 / 未登录的用例自己覆盖。
 */
import { beforeEach } from "vitest";
import { accountUi } from "../src/renderer/account";

beforeEach(() => {
  accountUi.loaded = true;
  accountUi.view.signedIn = true;
  accountUi.view.state = "active";
  accountUi.view.phase = "ok";
  accountUi.view.readOnly = false;
});
