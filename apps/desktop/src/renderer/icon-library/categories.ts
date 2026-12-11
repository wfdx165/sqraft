/**
 * 图标分类：按名字里的词根粗分，供面板的筛选胶囊使用。
 *
 * 不追求精确的图书馆分类——图标可以在多个分类里出现（一个 `message-circle`
 * 既算通信也算状态），面板只拿它做浏览入口，搜索始终跨分类。
 *
 * 规则按名字分词匹配（`shopping-cart` → shopping / cart），命中多个分类就都保留；
 * 一个都没命中的落到 `other`。新增分类只要往 `ICON_CATEGORY_RULES` 里加一条，
 * 面板与 i18n 用同一个 id。
 */
import type { IconCategoryId } from "@sqraft/ai-tools";

/** 分类 id 以 `@sqraft/ai-tools` 的 `ICON_CATEGORY_IDS` 为唯一真源（MCP enum 同源）。 */
export type IconCategory = IconCategoryId;

interface CategoryRule {
  id: Exclude<IconCategory, "other">;
  /** 名字里的词根；`-` 分词后逐段比对 */
  keywords: string[];
}

export const ICON_CATEGORY_RULES: readonly CategoryRule[] = [
  {
    id: "navigation",
    keywords: [
      "arrow", "chevron", "corner", "move", "navigation", "compass", "map", "pin", "locate",
      "route", "signpost", "milestone", "undo", "redo", "refresh", "rotate", "expand",
      "shrink", "maximize", "minimize", "fullscreen", "external", "link", "target", "crosshair",
      "gps", "direction", "globe",
    ],
  },
  {
    id: "actions",
    keywords: [
      "plus", "minus", "x", "check", "trash", "copy", "clipboard", "scissors", "edit", "pencil",
      "pen", "save", "download", "upload", "share", "search", "funnel", "filter", "sort", "settings",
      "cog", "sliders", "wrench", "hammer", "wand", "eraser", "brush", "paintbrush", "crop",
      "repeat", "replace", "power", "toggle", "import", "export", "archive", "lock", "unlock",
      "ban", "scan", "pipette", "eyedropper", "hand", "grab", "pointer", "mouse",
    ],
  },
  {
    id: "media",
    keywords: [
      "play", "pause", "stop", "skip", "volume", "speaker", "mic", "audio", "music", "camera",
      "video", "film", "image", "images", "photo", "disc", "radio", "podcast", "tv", "clapperboard",
      "headphones", "note", "waveform", "guitar", "piano", "drum", "metronome", "subtitles",
    ],
  },
  {
    id: "files",
    keywords: [
      "file", "files", "folder", "book", "notebook", "receipt", "paperclip", "package", "database",
      "drive", "archive", "bookmark", "clipboard", "scroll", "note", "sticky",
    ],
  },
  {
    id: "communication",
    keywords: [
      "mail", "message", "phone", "bell", "send", "inbox", "at", "rss", "reply", "forward",
      "megaphone", "headset", "voicemail", "speech", "chat", "comment",
    ],
  },
  {
    id: "people",
    keywords: [
      "user", "users", "person", "persons", "contact", "id", "badge", "accessibility", "baby",
      "smile", "angry", "meh", "handshake", "group", "team", "community",
    ],
  },
  {
    id: "devices",
    keywords: [
      "monitor", "smartphone", "tablet", "laptop", "keyboard", "mouse", "printer", "cpu", "memory",
      "server", "router", "wifi", "bluetooth", "usb", "battery", "plug", "socket", "cable",
      "antenna", "watch", "gamepad", "joystick", "chip", "cpu", "gpu", "pc",
    ],
  },
  {
    id: "time",
    keywords: [
      "clock", "alarm", "timer", "calendar", "history", "hourglass", "watch", "sunrise", "sunset",
      "schedule", "deadline", "time",
    ],
  },
  {
    id: "nature",
    keywords: [
      "sun", "moon", "cloud", "rain", "snow", "wind", "leaf", "tree", "trees", "flower", "mountain",
      "wave", "waves", "flame", "droplet", "star", "sparkle", "sparkles", "feather", "bug", "fish",
      "bird", "cat", "dog", "rabbit", "turtle", "snail", "sprout", "seed", "cactus", "palm",
      "planet", "orbit", "galaxy", "atom", "dna", "microbe", "rainbow", "tornado", "earth",
    ],
  },
  {
    id: "commerce",
    keywords: [
      "shopping", "cart", "bag", "credit", "card", "wallet", "banknote", "coins", "coin", "receipt",
      "tag", "tags", "percent", "gift", "truck", "store", "barcode", "qr", "package", "dollar",
      "euro", "yen", "pound", "ruble", "franc", "currency", "invoice", "discount", "sale",
    ],
  },
  {
    id: "layout",
    keywords: [
      "layout", "grid", "columns", "rows", "panel", "sidebar", "table", "list", "align",
      "distribute", "spacing", "frame", "layers", "box", "square", "circle", "triangle", "ruler",
      "scan", "between", "gap", "justify", "template", "dashboard", "component", "blocks",
    ],
  },
  {
    id: "status",
    keywords: [
      "exclamation", "info", "question", "ban", "lock", "unlock", "eye", "loader", "bug", "shield",
      "flag", "check", "x", "alert", "warning", "error", "success", "off", "slash", "signal",
    ],
  },
];

/** 一个图标属于哪些分类；命中多个就都返回，没命中归入 other。 */
export function categoriesOf(name: string, tags: readonly string[] = []): IconCategory[] {
  const tokens = new Set<string>(name.split("-"));
  for (const tag of tags) {
    for (const token of tag.split(/[\s-]+/)) {
      if (token) tokens.add(token);
    }
  }
  const result: IconCategory[] = [];
  for (const rule of ICON_CATEGORY_RULES) {
    if (rule.keywords.some((keyword) => tokens.has(keyword))) result.push(rule.id);
  }
  return result.length > 0 ? result : ["other"];
}
