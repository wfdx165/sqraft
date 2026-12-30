# 发版手册

Sqraft 发布 **macOS（arm64 与 x64）** 与 **Windows x64** 的安装包：
源码、安装包与下载页都在同一个公开仓库 [`wfdx165/sqraft`](https://github.com/wfdx165/sqraft)。
macOS 与 Windows 的自动更新都靠该仓库的 `releases/latest/download/latest.json`（ADR-0029）；
Windows 会后台下载 NSIS 安装包，点「现在重启」后打开安装向导并退出；安装目录不可写时仍需手动更新。
版本号、更新节奏、撤回与安全例外见 ADR-0049。
macOS 包自 2026-11 起用 **Developer ID Application 签名**，并由 Apple **公证**（ADR-0034）。
公证在 `afterSign` 阶段完成：提交后每 20 秒轮询一次，60 分钟上限，成功后把票据 staple 进 `.app`；
失败或超时用 `pnpm dist:resume` 续跑，排障与回退见本文末「公证排障与回退」。
发版机需要证书、Xcode 与公证凭据；Windows 包仍未签名。

> 发行仓库必须保持 **public**。私有仓库 = `latest.json` 404 = 自动更新静默失效。

## 一次性准备

```bash
brew install gh
gh auth login          # GitHub.com → HTTPS → 浏览器授权
gh auth status         # 确认账号对 wfdx165/sqraft 有写权限
```

`gh auth login` 是整条链路上唯一必须人工完成的步骤。

### macOS 签名（一次性）

发版机（目前是作者本机）至少要有一张证书；公证凭据现在也是必须项（`pnpm dist` 的前置检查会查）。

1. **Developer ID Application 证书**（不是 `Apple Development`，`pnpm dist` 缺它会在构建前就报错）：
   Xcode → Settings → Accounts → 选团队 → Manage Certificates… → `+` → Developer ID Application。
   验收：`security find-identity -v -p codesigning` 里能看到 `Developer ID Application: … (TEAMID)`。
2. **Xcode**（不是只有 Command Line Tools）：公证要用 `xcrun notarytool`。
   验收：`xcrun --find notarytool` 有输出。
3. **公证凭据**：推荐 App Store Connect → Users and Access → Integrations → App Store Connect API
   → Team Keys → `+`（角色 Developer），下载 `.p8`（只给一次）并记下 Key ID 与 Issuer ID。
   ```bash
   mkdir -p ~/.config/sqraft && install -m 600 ~/Downloads/AuthKey_XXXXXXXXXX.p8 ~/.config/sqraft/
   ```
   然后写进 shell profile（`.p8` 与密钥**不进仓库、不进 CI**）：
   ```bash
   export APPLE_API_KEY="$HOME/.config/sqraft/AuthKey_XXXXXXXXXX.p8"
   export APPLE_API_KEY_ID="XXXXXXXXXX"
   export APPLE_API_ISSUER="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
   ```
   验收（只读，不产生公证提交）：
   ```bash
   xcrun notarytool history --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER"
   ```
   返回 `No submission history.` 或历史列表即通过；`401` 说明 Key / Issuer / 角色不对。

证书与公证凭据只影响 `pnpm dist`（发版）；只想快速出个能跑的包用 `pnpm dist:dir`（不签名、不公证）。
证书到期（当前 2027-12-13）后续期，续期后重跑一次 `pnpm dist` 验收。

## 版本策略

| 版本 | 说明 |
|---|---|
| `0.0.1` | 内部开发版，不发布 |
| `0.0.2` | 第一个公开版 |
| `0.0.3` – `0.1.x` | 日常发版，**一律 patch** |
| `0.2.0` | 只在破坏性变更时使用：文件格式不兼容旧版、停止支持 macOS 11、更新协议不兼容（ADR-0049） |
| `1.0.0` | 暂不承诺，等格式与协作能力稳定后再定 |

- 版本号唯一真源是 `apps/desktop/package.json`；根 `package.json` 不带 `version` 字段。
- **完全手动**：直接编辑那个字段，`pnpm release` 只读不写，也不接受 `--bump` / `--version` 参数。
- 不做预发布版本号；GitHub 的 pre-release 只作为撤回坏版本的手段，不作为发布通道（ADR-0049）。
- 发版门槛只有两件与源码仓库无关的事：**发布说明必须存在且非空**、`pnpm test` 通过。脚本不检查分支、工作区或 tag。

## 每次发版

### 1. 改版本号（不构建）

编辑 `apps/desktop/package.json` 的 `version`，例如 `0.0.3`。没有脚本代劳——这是唯一真源。

### 2. 写发布说明

编辑 `docs/releases/vX.Y.Z.md`（复制上一版改名即可）。这份内容会原样成为 GitHub Release 正文，
并经 `latest.json` 显示在客户端「关于 → 更新」里（可滚动，四种界面语言看到的是同一份文本）。

**正文一律用英文，且必须短**——它不是 changelog，是"这一版用户需要知道什么"：

- 结构固定为 `## <version>` → 一段 2–3 句摘要（这一版是什么、影响谁）→ 2–4 个分节，每节 2–4 条要点。
- 全文 **不超过 40 行**（含空行）。超了就是写多了，砍掉细节而不是压紧排版；`pnpm release` 会提示但不拦。
- 只写用户能感知的东西：新能力、行为变化、需要用户动手的步骤、破坏性限制。
- 小节标题用能力名（`Account` / `Windows` / `Updates` / `Upgrade notes`），不用 `Added` / `Fixed` / `Changed` 这类模板。
- 不写实现细节（模块名、命令名、依赖版本、测试数量）、不写内部手点清单、不逐条罗列修复项——那些留在 PR、ADR 与 `.scratch/` 里。
- 摘要里不要复述要点列表，一句话说清这一版解决了什么问题。

文件缺失、或内容只有空白，`pnpm release` 直接中止；没有跳过开关。说明文件不必提交——脚本不读 git 状态。

**公证首发那版要写明**：macOS 包已签名并通过 Apple 公证，双击即可打开，不再需要手动放行。
从旧版本（未公证）更新上来的用户，更新完成后同样进入"双击即开"状态；这一次替换仍由旧版执行。

**文件格式变更必须写进说明**：`.sqraft` 的 `formatVersion` 提升后，旧版本客户端会**明确拒绝打开**并提示升级（`error.newerFormat`），不会“尽量解析”出一份坏稿，也不会静默丢字段（ADR-0029）。发布说明里要写清“旧版本需要先升级 Sqraft 才能打开”，不能只列新增功能。

### 3. 出包 + 创建 draft

构建与上传分开：`pnpm dist` 只负责构建（并写 `release/build.json`），`pnpm release` 只负责验收与上传。
上传失败可以单独重跑，不用再花几分钟重建。

**macOS（本机）**

```bash
pnpm dist          # clean → 类型检查 + 构建 → 签名 → 公证 + staple → dmg + zip → verify-pack → 写 build.json
```

签名期间没有进度输出，通常 1–3 分钟（`timestamp.apple.com` 被代理拖慢时可能到 8 分钟）。
公证由 `afterSign` 自己轮询：通常 1–5 分钟，每 20 秒一行状态，上限 60 分钟。
卡住或失败时不要从头重跑：`pnpm dist:resume` 会复用已签好的 `.app`，只补公证 / staple 并重打 dmg + zip。
它要求 `release/notary.json` 里有上一次的 submission id；没有这个文件（例如构建本身没跑到公证）就直接重跑 `pnpm dist`。
`pnpm dist:dir` 只出未打包目录（adhoc、不签名、不公证），不能发版。

**Windows（另一台机器）**

仓库拉到 Windows，`pnpm install && pnpm dist`（按宿主平台出 x64 的 NSIS 安装器），
得到 `release/Sqraft-<version>-windows-x64-setup.exe`，并在那台机器上按第 4 节的清单手点一遍。
把 exe 拷回 mac 的 `apps/desktop/release/`。

**创建 draft**

```bash
pnpm release
# 或：pnpm release --win ~/Downloads/Sqraft-0.0.5-windows-x64-setup.exe
```

依次执行：预检（发布说明存在、版本大于最新已发布版本、发行仓没有同名 release、gh 可用且仓库 public、
四语言 README 一致、`dependencies` 为空）→ 读 `release/build.json`（版本要对、
签名信息齐全且 `signing.notarized === true`；`--no-notarize` 的应急包在这里被拒收）→
检查 `release/` 里两个架构的 dmg / zip 与 exe 齐全 → `pnpm test` →
`verify-pack --expect-signed --expect-notarized`（ADR-0030 / ADR-0034）→
sha256 → `latest.json`（`mac-arm64` / `mac-arm64-dmg` / `mac-x64` / `mac-x64-dmg` / `win-x64`）→
`gh release create v<version> --draft` → 逐个 `gh release upload --clobber` → 回读断言六个资产齐全。

`build.json` 是"构建与上传解耦"的防护：版本对不上、签名 / 公证不齐、或产物不在清单里，
都直接中止。脚本不比对 git commit（`build.json` 里的 commit 仅作记录）：发版前自行确认产物
对应当前代码；构建时工作区不干净只告警。

`pnpm release` 不接受版本参数：版本只认 `apps/desktop/package.json`。
发布说明缺失、测试失败、产物缺失都会直接中止，不会创建 draft。

**抬 macOS 下限时**：同步改 `apps/desktop/electron-builder.yml` 的 `mac.minimumSystemVersion` 与
`apps/desktop/update.config.json` 的 `minOS`；`release.mjs` 会读两个架构 `.app` 的 `Info.plist` 交叉校验，
抬了下限却没填 `minOS`、或 `minOS` 低于实际下限都会中止（ADR-0049）。

脚本**不看分支与源码 tag**；发行仓的 `v<version>` tag 由 `gh release create` 创建，
同时充当源码的版本标记。

`verify-pack` 不通过也会中止：asar 里只允许 `out/**` 与 `package.json`，
出现 `.ts` / `.map` / `node_modules`，压缩或 fuse 状态不符合预期，或者（macOS）
签名不是 Developer ID Application、缺 hardened runtime、entitlements 缺 `allow-jit`，
都不会把包传上去；发版包还必须过 Gatekeeper 且公证票据已 staple。
Windows 侧的同一套断言接在 `pnpm dist` 末尾（检查 `release/win-unpacked/resources/app.asar`
与 `Sqraft.exe` 的 fuse），不通过就不会产出可拷走的 exe；`release` 会再跑一次 mac 侧。

draft 阶段线上不可见（`/releases/latest` 仍指向上一个版本），此时**验证不了自动更新**。

**上传失败 / 中断怎么重试**：直接重新执行 `pnpm release`。同名 draft 会被复用——脚本会更新 draft 说明、跳过远端已完整上传（名称与大小一致）的资产，只补传缺失或未完成的；单个文件失败会自动重试 3 次（间隔 2s / 5s）。仍失败时 draft 会保留，修好网络后再跑一次即可续传。也可以手动兜底：

```bash
gh release upload v<version> \
  apps/desktop/release/Sqraft-<version>-macos-arm64.dmg \
  apps/desktop/release/Sqraft-<version>-macos-arm64.zip \
  apps/desktop/release/Sqraft-<version>-macos-x64.dmg \
  apps/desktop/release/Sqraft-<version>-macos-x64.zip \
  apps/desktop/release/Sqraft-<version>-windows-x64-setup.exe \
  apps/desktop/release/latest.json \
  --repo wfdx165/sqraft --clobber
```

可选参数：

- `pnpm release --win <路径>`：把指定 exe 复制成 `Sqraft-<version>-windows-x64-setup.exe` 放进 `release/`
- `pnpm release --publish`：验收后直接正式发布（跳过 draft）
- `pnpm release --preflight`：只跑检查（发布说明 + README + GitHub 侧），不构建、不上传

### 4. 验收 draft

```bash
gh release view v0.0.2 --repo wfdx165/sqraft --json isDraft,assets \
  --jq '{draft:.isDraft, assets:[.assets[].name]}'
```

应看到六个资产：`Sqraft-<version>-macos-arm64.dmg`、`Sqraft-<version>-macos-arm64.zip`、
`Sqraft-<version>-macos-x64.dmg`、`Sqraft-<version>-macos-x64.zip`、
`Sqraft-<version>-windows-x64-setup.exe`、`latest.json`。

**产物命名**（0.1.3 起）：文件名带平台段，macOS 是 `Sqraft-<version>-macos-<arch>.dmg|zip`，
Windows 是 `Sqraft-<version>-windows-x64-setup.exe`；`setup` 标明是安装器。
0.1.2 及以前仍是无平台段的旧名，**线上旧资产不重命名**。
`latest.json` 的五个键（`mac-arm64` / `mac-arm64-dmg` / `mac-x64` / `mac-x64-dmg` / `win-x64`）
保持不变——客户端按清单里的 URL 下载，不解析文件名，所以改名不影响自动更新。

macOS 装一次再发布。**用浏览器下载**（这样会带上隔离标记，才是用户真实路径），别用 `gh`：

```bash
mkdir -p /tmp/sqraft-check
open https://github.com/wfdx165/sqraft/releases   # 找到 v<version> 的 draft，下载 dmg
```

拖进「应用程序」后双击：**不应出现任何 Gatekeeper 提示**，直接启动；签名与公证都正常时
也不应出现「已损坏」。若提示与此不符，先在本机复查产物：

```bash
APP=apps/desktop/release/mac-arm64/Sqraft.app   # x64 包在 release/mac/Sqraft.app
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv --verbose=4 "$APP" | grep -E "Authority|TeamIdentifier|flags"
spctl --assess --type execute --verbose=4 "$APP"   # 应为 source=Notarized Developer ID
xcrun stapler validate "$APP"                      # 应为 The validate action worked
```

首次验证时建议再开一个干净的 macOS 用户账号（Gatekeeper 有缓存，同一账号重复安装看不准）。

Windows 侧在装过 `Sqraft-<version>-windows-x64-setup.exe` 的机器上确认：

- 安装向导能改目录；安装后开始菜单与桌面都有快捷方式；卸载后 `%APPDATA%\Sqraft` 还在
- 双击 `.sqraft` 文件能直接打开
- 新建 → 画图 → 保存 → 关窗重开内容一致；嵌图、MCP 建节点、演示模式都正常
- 工具栏/「关于」里的更新提示能打开下载页

确认：能启动、关于面板版本正确、能新建/保存 `.sqraft`、MCP 能连。

### 5. 正式发布

```bash
pnpm publish:release
```

它不重新构建，只做：检查 draft 资产齐全 → `gh release edit --draft=false` →
轮询 `latest.json` 直到匿名可读（GitHub 的 `latest` 有缓存，通常几秒到半分钟）→
自动清理超出保留窗口的旧版本（见下节）。`pnpm release --publish` 走同一条清理链路。

手动复查：

```bash
curl -s https://github.com/wfdx165/sqraft/releases/latest/download/latest.json | head -c 200
```

返回的 `version` 是新版本即成功。

## 旧版本清理（最多保留 5 个版本）

GitHub 上的 release 按**非 draft 版本**计数（正式版与 pre-release 都算，draft 不算也不删），按版本号从大到小排序，最多保留最新 **5 个**；超出窗口的旧版本在正式发布成功且 `latest.json` 生效后自动清理。

- 删除命令等价于 `gh release delete <tag> --repo wfdx165/sqraft --yes --cleanup-tag`：release、资产与 `v<version>` git tag 一起删除；
- 非 `vX.Y.Z` 形式的异常 tag 不参与计数，也不会被自动删除；
- 清理失败只打印警告与待删清单，**不会让已成功上线的发版命令失败退出**；修复后重跑 `pnpm release:prune` 即可；
- 手动预览 / 补跑：

  ```bash
  pnpm release:prune --dry-run   # 列出保留与将删除的版本，不删任何东西
  pnpm release:prune             # 立即清理（release、资产与 git tag 一起删）
  ```

存量旧版本不会主动回填清理：下次 `pnpm publish:release` / `pnpm release --publish` 成功时自动清，或手动运行 `pnpm release:prune`。删除旧 release 不影响 `/releases/latest/download/latest.json` 与 README 的“最新版下载”链接。

### 6. 改 README / 截图时

四份 README 直接改在本仓库（发行仓就是本仓库），随代码一起提交：

```bash
pnpm --filter @sqraft/desktop run check:readmes
```

校验四份文件齐全、首行语言切换链接完整、二级标题数量一致、许可段都指向 Apache-2.0；
`pnpm release` 的预检与 CI 也会跑同一条命令，不一致直接中止。

## 第一个版本（0.0.2）的特殊之处

- 现有 `0.0.1` 没有更新器，`0.0.2` 必须**手动安装**；
- 首个版本没有"上一版"可测自动更新——真正的更新链路要等 `0.0.3` 才能验证。

## 自动更新验证（发 0.0.3 时）

1. 用 `0.0.2` 的 dmg 装好应用；
2. 发 `0.0.3`（改版本号 → 写说明 → `release` → `publish:release`）；
3. 打开已装的 `0.0.2`：菜单 **帮助 → 检查更新…**（手动检查不受最小检查间隔限制）；
4. 应看到后台下载 → 工具栏出现「重启更新」→ 保存守卫 → 重启 → 关于面板显示 `0.0.3`；
5. 回滚演练：退出应用 → `pnpm stage:update` → 启动 → 重启更新，确认替换与备份清理；
   把 `update.zip` 换成坏包重复一次，确认"回滚 + 提示 + 胶囊不再出现"。

## 撤回一个坏版本（零代码）

发布后才发现包坏了，按 ADR-0049 走发布侧撤回，不改客户端：

1. 删除坏版本的 release（`gh release delete v<version> --repo wfdx165/sqraft --yes --cleanup-tag`，release、资产与 git tag 一起删），或把它改成 **pre-release**（`gh release edit v<version> --repo wfdx165/sqraft --prerelease`，保留 tag）。
   `releases/latest` 会回到上一个正式版本，客户端比较版本号后当作“已最新”。
2. 上一版始终在自动保留的最近 5 个版本窗口内，无需手工处理；不要为了回退而改动上一版。
3. **已经下载完、进入“就绪”的用户仍会安装坏版本**；客户端不做自动降级，尽快发下一个 patch 修复。
4. 撤回后复查 `latest.json` 已回到上一版：

   ```bash
   curl -s https://github.com/wfdx165/sqraft/releases/latest/download/latest.json | head -c 200
   ```

不要用“改 `latest.json` 指向旧版本”的方式撤回：GitHub 的 `releases/latest` 跟随最新的正式 release，单独换资产容易留下不一致的清单。删 release / 改 pre-release 是唯一需要记的步骤。

## 故障处理

| 症状 | 处理 |
|---|---|
| 预检报"找不到 gh" | `brew install gh && gh auth login` |
| 预检报 401/403 | `gh auth status`，必要时 `gh auth login`；确认对仓库有写权限 |
| 仓库不是 public | 改成 public（否则更新链路必然 404） |
| `release vX 已存在` | 先改 `apps/desktop/package.json` 的 version；或删掉旧 release 与同名 tag 再重试 |
| 预检报"缺少发布说明" | 写 `docs/releases/vX.Y.Z.md`（复制上一版，正文用英文）；不能为空 |
| 预检报"版本必须大于最新已发布版本" | 改 `apps/desktop/package.json` 的 version，发版一律 patch |
| `dist: 找不到 Developer ID Application 证书` | Xcode → Manage Certificates 建证书；或先 `pnpm dist:dir` 出个不签名的快包 |
| `dist: 缺少公证凭据` / 凭据不完整 | 在 shell profile 配 `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`（或备用两组），`source` 后重试 |
| 公证报 `401` / `Authentication failed` | Key ID / Issuer ID 对不上，或该 Key 被吊销；重下一把 Team Key |
| `notarytool` 找不到 | 装完整 Xcode（只有 Command Line Tools 没有 notarytool），然后 `sudo xcode-select -s /Applications/Xcode.app` |
| 公证失败 `Invalid` | `pnpm dist` 已自动打印 `notarytool log` 的问题列表：常见是 entitlements 缺 `allow-jit`、嵌套包签名不完整 |
| `stapler validate` 失败 | 公证没跑（凭据没生效）或公证后又改过包；`pnpm dist:resume` 补 staple，别手工改产物 |
| 公证超过 60 分钟仍 `In Progress` | `dist` 会明确失败并给 submission id；先 `xcrun notarytool info <id> …` 复查，再 `pnpm dist:resume`。别反复提交（会撞 API Key 频率限制），见文末「公证排障与回退」 |
| `signing` 之后长时间没有输出 | 正常现象：签名要逐个签嵌套 bundle，不打印进度，通常 1–3 分钟、TSA 慢时更久 |
| 签名阶段异常慢（5 分钟以上/每次发版都这样） | 代理把 `timestamp.apple.com` 劫持到 `198.18.x.x`（fake-ip）会让 `codesign --timestamp` 反复重试。给该域名加 **DIRECT** 规则或临时关 VPN；验收：`dig +short timestamp.apple.com` 返回真实 Apple IP |
| 构建失败 | 版本号已改好，修完直接重跑 `pnpm dist` |
| 资产缺失 / 体积异常 | 删掉 draft 重跑，不要手动补传（sha256 必须和包一致） |
| 发布后才发现包坏了 | 按「撤回一个坏版本（零代码）」删 release（`--cleanup-tag` 连同 git tag 一起删）或改 pre-release（保留 tag）；已下载的用户仍会安装，尽快发修复版 |
| 旧版本清理失败 / 想手动清理 | `pnpm release:prune --dry-run` 预览，`pnpm release:prune` 重跑；最多保留最新 5 个非 draft 版本，失败不影响已上线版本 |
| 发布后很久没有自动更新 | 自动检查有 4 小时最小间隔，安装发生在退出时；让用户「帮助 → 检查更新…」立即检查，或等下一周期（ADR-0049） |
| `latest.json` 一时还是旧版本 | GitHub 缓存，等几十秒重试；`publish:release` 已经内置轮询 |

## 元数据与文件

`latest.json`（由 `release.mjs` 生成，作为 Release 资产上传）：

```json
{
  "version": "0.0.3",
  "publishedAt": "2026-11-08T09:00:00.000Z",
  "notes": "…",
  "assets": {
    "mac-arm64": { "url": "…arm64.zip", "size": 123, "sha256": "…" },
    "mac-arm64-dmg": { "url": "…arm64.dmg", "size": 123, "sha256": "…" },
    "mac-x64": { "url": "…x64.zip", "size": 123, "sha256": "…" },
    "mac-x64-dmg": { "url": "…x64.dmg", "size": 123, "sha256": "…" },
    "win-x64": { "url": "…exe", "size": 123, "sha256": "…" }
  }
}
```

- `win-x64` 指向 `Sqraft-<version>-windows-x64-setup.exe`；Windows 客户端下载后，点「现在重启」时打开 NSIS 安装向导
- `minOS`（可选，当前不填）：值在 `apps/desktop/update.config.json` 的 `minOS`；`pnpm release` 会读两个 `.app` 的 `LSMinimumSystemVersion` 交叉校验——抬了下限却没填、或 `minOS` 低于下限，直接中止。0.1.2 起客户端识别，低于该版本的系统只提示、不下载（ADR-0049）
- Windows 用户级安装支持后台下载，点「现在重启」后打开 NSIS 安装向导并由用户完成安装；Program Files 等不可写目录只提示手动更新
- 仓库地址的唯一真源：`apps/desktop/update.config.json`（客户端与脚本读同一份）
- 发布说明：`docs/releases/v<version>.md`（必须存在且非空）
- 下载页 README 有四份，改一份要同步其余三份（`pnpm --filter @sqraft/desktop run check:readmes` 会校验）
- 客户端检查地址：`https://github.com/<repo>/releases/latest/download/latest.json`

## 公证排障与回退

公证默认开启：`pnpm dist` 在签完 `.app` 后由 `afterSign`（`scripts/after-sign.mjs`）提交
notarytool、轮询、staple，然后 electron-builder 才打 dmg / zip（票据必须进包）。
状态写在 `release/notary.json`（按架构分槽：`{ arm64, x64 }`，各含 submission id、状态、CDHash、staple 时间），
`pnpm dist:resume` 靠它决定每个架构做什么；`pnpm clean` 会随 `release/` 一起清掉。

### 卡住 / 超时 / 失败

- 轮询上限 60 分钟，超时**不自动重试**（重试会在 Apple 侧堆重复提交）。
  `dist` 以非 0 退出并打出 submission id，`.app` 已签好留在对应架构目录（`release/mac-arm64/` 或 `release/mac/`）。
- 先查状态与原因（只读）：

  ```bash
  xcrun notarytool info <submission-id> --key "$APPLE_API_KEY" \
    --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER"
  xcrun notarytool log <submission-id> --key "$APPLE_API_KEY" \
    --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER"
  ```

- 状态已是 `Accepted` 时接着走，不重新构建：

  ```bash
  pnpm dist:resume
  ```

  `dist:resume` 按架构决定动作：已公证 → 只 `--prepackaged` 重打 dmg + zip（不重签，票据不会失效）；
  `.app` 在但公证没完成 → 补轮询 / staple；**某个架构连 `.app` 都没有**（前一个架构失败时，
  electron-builder 不会继续构建后一个）→ 补跑该架构的完整构建，含签名与一次新的公证提交。

- 状态是 `Invalid`：`dist` 会自己把 `notarytool log` 的问题列表打出来；修正后重跑 `pnpm dist`。
- 轮询期间机器休眠会让 `notarytool` 以 `-1009 offline` 退出：用 `caffeinate -i pnpm dist`。
- 排障时优先用 `pnpm dist:dir` 验证构建侧问题，它不签名、不公证、不产生公证提交。

### 应急出包（不公证）

```bash
pnpm dist --no-notarize
```

只签名不公证，`build.json` 记 `signing.notarized=false`；`pnpm release` 会拒收，
产物只能本机自测。要发版必须重跑带公证的 `pnpm dist`。

### 回退到只签名

只有 Apple 公证服务再次长时间不可用、且必须发版时才做，三处一起改，并同步四语 README、
`SECURITY.md`、`CONTRIBUTING.md` 与当版发布说明（把"双击即开"改回"首次需手动放行"）：

1. `apps/desktop/scripts/dist.mjs`：`NOTARIZE = false`（前置检查不再要求公证凭据）；
2. `apps/desktop/scripts/release.mjs`：去掉无条件的 `--expect-notarized`，
   以及 `release-utils.mjs` 的 `signingProblems()` 里"必须 notarized"那一条；
3. `apps/desktop/electron-builder.yml`：`afterSign` 可以留着（`SQRAFT_SKIP_NOTARIZE=1` 时钩子直接返回）。

回退期间不要再手工给 electron-builder 传 `-c.mac.notarize=true`：那条内建路径没有轮询与超时，
2026-11 的"静默挂一天"就是它。公证的提交、轮询、超时与续跑都在 `scripts/notarize.mjs`。
