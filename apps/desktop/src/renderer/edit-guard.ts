/**
 * 文档可编辑态的统一入口守卫。
 *
 * 只读 / 停用锁定时允许打开、查看、缩放、平移、演示与复制，但任何会改文档的动作
 * 都必须先过这里。`DocStoreFacade.apply/transact` 还有一道兜底，防止新入口漏接。
 */
import { accountCanEdit, accountUi } from "./account";
import { showToast } from "./toast";
import { t } from "./i18n";

export function canEditDocument(): boolean {
  return accountCanEdit.value;
}

/** 给出当前为什么不能编辑的提示（锁定/未登录优先于只读）。 */
export function notifyEditBlocked(): void {
  showToast(t(accountUi.view.readOnly ? "account.toast.readOnly" : "account.toast.loginRequired"));
}

/** 可以编辑返回 true；否则提示并返回 false。 */
export function ensureEditable(): boolean {
  if (canEditDocument()) return true;
  notifyEditBlocked();
  return false;
}
