**English** · [中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md)

# Sqraft

> A lightweight UI design tool for desktop — local `.sqraft` files, a built-in Agent, and MCP for external agents.

Use Sqraft to design interfaces with frames, components, auto layout, design tokens and gradients. It also exposes the same editing tools over **MCP** to Claude Code, Grok Build and other agents, and ships with a built-in Agent that talks to model providers using your own API key.

Website: [sqraft.design](https://sqraft.design/) · Source: [GitHub](https://github.com/wfdx165/sqraft)

Designs are `.sqraft` files on your disk. Sqraft needs an account to use — you sign in through your browser — and your files stay local.

![Sqraft editor](docs/images/editor.png)

## Download

### [⬇ Download the latest version](https://sqraft.design/#download)

- **macOS 11.7+ · Apple Silicon** · about 120 MB · `Sqraft-<version>-macos-arm64.dmg`
- **macOS 11.7+ · Intel** · about 120 MB · `Sqraft-<version>-macos-x64.dmg`
- **Windows 10 22H2 / Windows 11 · x64** · about 100 MB · unsigned · `Sqraft-<version>-windows-x64-setup.exe`
- Linux is not supported
- Releases are also attached to [GitHub Releases](https://github.com/wfdx165/sqraft/releases), together with release notes; only the latest 5 versions are kept. The `macos` `.zip` next to each `.dmg` is what the macOS updater downloads

## Install

On first launch Sqraft shows a full-window sign-in screen: sign in in your browser and enter the 6-digit code shown in the app. There is no password form in the app. One account can be bound to 3 desktop devices, shared by macOS and Windows.

### macOS

1. Open the downloaded `.dmg` and drag **Sqraft** into Applications
2. The app is signed and notarized by Apple, so it opens on double-click — no manual allow needed
3. Afterwards the app checks for updates on launch: new versions download in the background, a "Restart to update" button appears in the toolbar, and quitting or clicking it finishes the upgrade

If you would rather not auto-update, **Help → Check for Updates…** checks manually at any time.

### Windows

1. Run `Sqraft-<version>-windows-x64-setup.exe`. SmartScreen warns because the installer is unsigned: click **More info → Run anyway**
2. The wizard lets you choose the install folder; by default it installs for the current user (no administrator rights). Start-menu and desktop shortcuts are created — just delete the desktop one if you don't want it
3. Double-click any `.sqraft` file to open it in Sqraft
4. Updates are manual: when a new version is out, the app shows a **Download** chip that opens the download page; uninstalling keeps your data in `%APPDATA%\Sqraft`

## What you can do

- **Vector canvas**: rectangles, ellipses, polygons, lines, pen paths, text; infinite canvas with multiple pages
- **Auto layout**: direction, gap, padding, hug / fill / fixed, wrapping, drag to reorder
- **Components**: main components, instances, slots, overrides, swapping, and component sets with enumerated variants
- **Prototype links**: click a layer to jump to another page or go back, with instant / fade transitions; present mode scrolls pages and `H` highlights hotspots
- **Design tokens**: colors, numbers (font size, radius, spacing…) and gradients; change once and it applies everywhere. In strict mode a literal color from an agent comes back as `TOKEN_REQUIRED`, with the nearest tokens
- **Editing**: multi-select, marquee, align and distribute, drag to reparent, grouping, guides, snapping
- **Effects**: drop shadow, inner shadow, layer blur, background blur
- **Gradients**: linear, radial, angular and diamond fills and strokes, editable on the canvas (endpoints, center, radius, angle) and down to each stop — drag, insert, delete; six built-in presets plus your own, saved locally
- **Images**: drag in, paste, crop, mask, linked images (cached locally); drop an `.svg` to import editable vectors, or hold `⌥` to insert it as an image
- **Icons**: a built-in Lucide library (2,177 icons, 24×24, offline) — search by English name or common Chinese aliases, browse 13 categories, click or drag onto the canvas to insert, and swap an icon in place from the right-click menu; size presets 16–48
- **Built-in Agent**: a floating panel you can drag and resize. Add a provider key in **Settings → AI** and ask for edits in plain language; messages sent during a run are queued, and you can stop, retry or continue. It uses the same tools, guards and undo history as external agents — every tool call is one undo step. Attach images or files (text/Markdown, Word `.docx`, PowerPoint `.pptx`, PDF up to 20 MB / 200 pages); the `design.md` next to the current `.sqraft` file is loaded as a read-only design spec and can be generated or updated, and the Agent can read other text files in that folder (it only writes `design.md`). When a run finishes while you are on another tab, have the panel hidden or the window in the background, you get a toast and a dot on the Agent button; in the background it also sends a system notification. Scrolling up in the chat stops auto-follow and shows a jump-to-bottom button
- **External agents (MCP)**: agents search and read only the page or subtree they need (even in 100k-layer files), create nodes and change styles over MCP (44 tools), and get warnings on every write (zero-size, clipped text, missing tokens) so they fix themselves; models without vision can read a text summary of the screen. They can also wire prototype links, so a generated design is clickable; one tool call = one undo step. While an MCP client works, an on-canvas cursor shows its name and where it is changing the document (toggle in **Settings → MCP**)
- **Examples**: the welcome page ships a login page, a card grid and a gradient-heavy landing page you can open and take apart
- **Export**: the export matrix writes PNG 1×/2×/4× and optional SVG into one zip, named after document, page and layer; single PNG / SVG export from the selection or the active page, plus `Copy as ▸` for the clipboard. PPTX export turns chosen pages into slides — pick and reorder pages for each export and pick 16:9, 4:3 or follow-page size; each page is rendered as a full-page 2× image
- **Interface languages**: 中文 / English / 日本語 / 한국어, with optional automatic system-language detection

## Connect AI

There are two ways to use AI with Sqraft: the built-in Agent inside the app with your own API keys, or external MCP clients such as Claude Code and Grok Build.

### Built-in Agent

Open **Settings → AI** and add a key for OpenCode Go, OpenAI, Anthropic, Google Gemini, DeepSeek or OpenRouter (fixed official endpoints), or add a custom OpenAI-compatible provider with any HTTP/HTTPS Base URL, including LAN and local servers where the key is optional. Providers can be enabled, disabled or cleared and connections tested from the same screen; saved keys are shown masked and can be copied into the clipboard (the key is decrypted and written by the main process, never sent back to the page).

Keys are stored encrypted in the operating system's secure storage on this device only. Conversations live in memory per document tab — they are not written to disk or into `.sqraft`. Message content and any document content the Agent reads are sent to the provider you selected; the app shows a notice before you start.

The Agent runs edits through the same command layer and undo history as the rest of the app. It can use images on vision models, parse attachments in a background process, read the `design.md` design spec and other workspace text files, and show its progress as collapsible steps.

### External MCP agents

While the app is running it serves an MCP endpoint on localhost, so you can attach the agent you already use:

```
http://127.0.0.1:7331/mcp
```

The app must stay running (there is no CLI, and clients cannot launch it). If the port is taken the app moves to the next free one; the actual address is shown on the welcome page and under **Sqraft → Configure MCP…** (in the File menu on Windows).

Open **Sqraft → Configure MCP…** and tick the clients you use. Sqraft writes only its own `sqraft` entry, backs up the config first, and keeps the address in sync when the port changes; restart the client afterwards. If a client is not detected, its CLI is missing, or the config is not writable, copy a snippet instead. On Windows the one-click setup is implemented but not yet verified on a real machine — the snippets below always work.

<details>
<summary>Claude Code</summary>

```bash
claude mcp add --transport http sqraft http://127.0.0.1:7331/mcp
```

</details>

<details>
<summary>OpenCode</summary>

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "sqraft": { "type": "remote", "url": "http://127.0.0.1:7331/mcp" }
    }
  }
}
```

</details>

<details>
<summary>Grok Build</summary>

Agents Window reads `~/.cursor/mcp.json` (the **Configure MCP…** panel writes there too; the Terminal UI reads the same file for compatibility):

```jsonc
{
  "mcpServers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

The Grok Build Terminal UI (`grok`) can also be configured in `~/.grok/config.toml`:

```toml
[mcp_servers.sqraft]
url = "http://127.0.0.1:7331/mcp"
```

</details>

<details>
<summary>Other mcpServers clients</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>


<details>
<summary>Codex</summary>

```toml
[mcp_servers.sqraft]
url = "http://127.0.0.1:7331/mcp"
```

</details>

<details>
<summary>VS Code</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "type": "http", "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

<details>
<summary>Zed</summary>

```jsonc
{
  "context_servers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

The endpoint only listens on `127.0.0.1` and rejects requests carrying an `Origin` header, but it has **no token**: any other process on the same machine can connect. Concurrent requests from multiple clients run one at a time.

## Local-first

- A design is a `.sqraft` file on disk (a zip container: snapshot + image assets); there is no cloud storage
- An account is required; sign-in happens in your browser and there is no password form in the app. One account supports 3 desktop devices
- After an online check you can use the app fully offline for 30 days, then 7 more days with a warning banner, then it turns read-only: viewing, zooming, presenting and copying still work, while editing, saving, exporting and MCP writes are blocked. Local files are not moved or deleted
- There is no telemetry. Outbound requests are account and session checks, update checks, linked images you added yourself, and model provider requests when you use the built-in Agent with your own key
- Operation logs go to the system log directory (macOS: `~/Library/Logs/Sqraft/`); **Help → Open Logs Folder** takes you there
- Uninstalling removes the app; data and preferences stay in `~/Library/Application Support/Sqraft/` (macOS) or `%APPDATA%\Sqraft` (Windows) and can be deleted as well

## Build from source

Requirements: macOS 11.7 or later (Apple Silicon or Intel) or Windows x64, Node.js 22.12 (see `.nvmrc`) and pnpm 12.23.0.

```bash
pnpm install
pnpm dev      # electron-vite dev server with renderer HMR
pnpm test     # vitest across packages
pnpm build    # type check + production bundle
pnpm dist     # host platform: macOS arm64 + x64 dmg + zip each, or the Windows x64 installer
```

`pnpm dist` signs and notarizes the macOS build, so it needs a Developer ID certificate and Apple notarization credentials; use `pnpm dist:dir` for an unsigned local package.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and the review process.

## Requirements and known limitations

- **macOS 11.7+** on Apple Silicon or Intel
- **Windows 10 22H2+ or Windows 11 (x64)**; Windows on ARM (ARM64) and Linux are not supported
- An account is required (sign in through your browser; 3 desktop devices per account). Offline use lasts 30 days plus a 7-day grace period, then the app is read-only
- The macOS app is **signed and notarized**: it opens on the first try without a Gatekeeper prompt. The Windows installer is **unsigned**, so SmartScreen warns on the first run
- Auto-update is macOS-only; on Windows you download and run the new installer yourself
- No Figma import: start a new document, or bring individual SVG assets
- CJK text uses each system's own fonts, so line breaks can shift between macOS and Windows
- No real-time collaboration, no cloud sync

## Community

- Questions and ideas: [GitHub Discussions](https://github.com/wfdx165/sqraft/discussions)
- Bugs and feature requests: [issues](https://github.com/wfdx165/sqraft/issues)

## License and feedback

Sqraft is open source under the [Apache License 2.0](LICENSE). The "Sqraft" name and the application icon are not covered by the license — forks must use a different name and icon.

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). For bugs or feature requests, open an [issue](https://github.com/wfdx165/sqraft/issues).

---

Sqraft = **Square** + **Craft**.
