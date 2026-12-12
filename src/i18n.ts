import { useEffect } from "react";

export type Language = "zh" | "en";
export type LanguagePreference = "auto" | "zh" | "en";

const HAN = /[\u3400-\u9fff]/;

export function detectSystemLanguage(): Language {
  const locale =
    typeof navigator !== "undefined"
      ? navigator.language || navigator.languages?.[0] || ""
      : "";
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function resolveLanguage(preference: LanguagePreference): Language {
  return preference === "auto" ? detectSystemLanguage() : preference;
}

export const LANGUAGE_OPTIONS: Array<{
  value: LanguagePreference;
  label: string;
}> = [
  { value: "auto", label: "跟随系统" },
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
];

const EN_TEXT: Record<string, string> = {
  // Modes
  智能替换: "Smart replace",
  无痕: "Smooth",
  无痕抹除: "Smooth erase",
  马赛克: "Mosaic",
  "原位示例文本替换，贴合原图字体与基线。":
    "Replaces text in place with realistic samples that match the original font and baseline.",
  "采样周围底色覆盖原文字。":
    "Samples the surrounding background and covers the original text.",
  "确定性乱序色块，缩放时纹路稳定。":
    "Deterministic scrambled blocks that stay stable while zooming.",
  "原位示例文本替换，贴合原图字体与基线":
    "Replaces text in place with realistic samples that match the original font and baseline",
  "采样周围底色覆盖，让文字自然消失":
    "Samples the background and makes the text disappear naturally",
  "乱序色块覆盖，稳定且不可逆":
    "Scrambled blocks that are stable and irreversible",

  // Sensitive labels
  "API 地址": "API URL",
  密钥: "Secret",
  "IP/端口": "IP / port",
  邮箱: "Email",
  手机号: "Phone",
  密码: "Password",
  路径: "Path",

  // Toolbar
  撤销: "Undo",
  重做: "Redo",
  清空: "Clear",
  读取剪贴板: "Read clipboard",
  保存: "Save",
  "保存 PNG": "Save PNG",
  复制并关闭: "Copy & close",
  历史: "History",
  设置: "Settings",
  智能扫描: "Smart scan",
  "扫描中…": "Scanning…",
  重新扫描: "Rescan",
  "一键全码": "Redact all",
  "清除建议": "Dismiss suggestions",
  适应: "Fit",
  "1:1 原图尺寸": "1:1 original size",
  已选中打码框: "Redaction selected",
  删除: "Delete",
  关闭: "Close",
  关闭面板: "Close panel",

  // Main hints / status
  "请先读取一张截图。": "Read a screenshot first.",
  "正在加载本地识别引擎…": "Loading the local OCR engine…",
  "未发现疑似敏感信息。": "No likely sensitive information found.",
  "扫描失败，请重试。": "Scan failed. Try again.",
  "已全部转为正式打码。": "All suggestions were converted to redactions.",
  "已清除全部建议。": "All suggestions cleared.",
  "已撤销这一处打码。": "Removed this redaction.",
  "没有可撤销的操作。": "Nothing to undo.",
  "已撤销上一步操作。": "Undid the last action.",
  "检测截图中的密钥、Token、IP、邮箱、手机号和用户名路径。":
    "Detects API keys, tokens, IPs, emails, phone numbers, and usernames in file paths.",
  "载入截图后即可检查敏感信息。":
    "Load a screenshot to check it for sensitive information.",
  "清除全部候选框": "Dismiss every suggestion",
  清空全部打码: "Clear all redactions",
  智能扫描敏感信息: "Smart scan for sensitive information",
  正在扫描敏感信息: "Scanning for sensitive information",
  打码模式: "Redaction mode",
  "剪贴板截图打码画布": "Screenshot redaction canvas",
  "扫描截图中的密钥、Token、IP、邮箱、手机号和用户名路径 (S)":
    "Scan the screenshot for secrets, tokens, IPs, emails, phone numbers, and usernames (S)",
  "读取剪贴板中的截图": "Read a screenshot from the clipboard",
  "保存为本地 PNG": "Save as a local PNG",
  "复制高清打码图并隐藏窗口 (Enter)":
    "Copy the full-resolution redacted image and hide the window (Enter)",
  "历史记录：重新载入复制过的原图":
    "History: reload a previously copied source image",
  "把全部候选框转为当前模式的正式打码，可一次撤销":
    "Redact every suggestion in the current mode, in one undoable action",
  "适应窗口 (Ctrl+0)": "Fit to window (Ctrl+0)",
  "1:1 原图尺寸 (Ctrl+1)": "1:1 original size (Ctrl+1)",
  "撤销 (Ctrl+Z)": "Undo (Ctrl+Z)",
  "重做 (Ctrl+Y)": "Redo (Ctrl+Y)",
  "清空全部打码 (可撤销)": "Clear all redactions (undoable)",

  // Empty state
  "复制一张截图开始": "Start by copying a screenshot",
  "Alt+Q 按设置执行静默或编辑动作，也可以手动读取。":
    "Alt+Q runs the configured silent or editor action; you can also load manually.",
  "载入后拖拽框选，滚轮缩放，空格拖移。":
    "After loading, drag to select, scroll to zoom, and hold Space to pan.",
  "Alt+Q 默认动作 · Alt+Shift+Q 反向动作":
    "Alt+Q default action · Alt+Shift+Q inverse action",
  "正在读取剪贴板…": "Reading clipboard…",
  "正在将系统剪贴板中的截图载入画布。":
    "Loading the screenshot from the system clipboard onto the canvas.",
  "剪贴板里没有图片": "No image in the clipboard",
  "先复制一张截图，再点击「读取剪贴板」重试。":
    "Copy a screenshot first, then click “Read clipboard” again.",
  "无法访问剪贴板": "Cannot access the clipboard",
  "请检查系统剪贴板权限后重新读取。":
    "Check the clipboard permission and try reading again.",
  "读取剪贴板失败": "Could not read the clipboard",
  "请重新复制截图后再试一次。":
    "Copy the screenshot again and retry.",
  "正在读取…": "Reading…",

  // History
  "历史记录": "History",
  "仅保存在本机": "Stored only on this device",
  "这里保存的是打码前的原图，可能仍含敏感信息，仅存于本机应用数据目录。":
    "These are the original images from before redaction. They may still contain sensitive data and are stored only in this device's app data folder.",
  "刷新": "Refresh",
  "刷新历史": "Refresh history",
  "清空全部历史": "Clear all history",
  "确定清空全部历史？": "Clear all history?",
  "所有本地原图 PNG 和索引会被彻底删除，无法恢复。":
    "All local source PNGs and the index will be permanently deleted. This cannot be undone.",
  "确认清空": "Clear everything",
  "取消": "Cancel",
  "正在读取历史…": "Loading history…",
  "还没有复制过打码图": "No redacted screenshots yet",
  "只有实际复制输出时，才会保存打码前的原图。":
    "A source image is saved only when you actually copy a redacted output.",
  "重新载入这张原图": "Reload this source image",
  "删除这条历史": "Delete this history entry",
  "未知时间": "Unknown time",
  "已清空全部历史记录": "All history cleared",
  "已保存": "Saved",
  "张原图": "images",
  "上次打码": "Last redacted",
  "处": "items",
  "历史记录读取失败。": "Could not read the history.",
  "载入历史原图失败。": "Could not load the source image.",
  "历史原图读取失败。": "Could not read the source image.",
  "删除历史记录失败。": "Could not delete the history entry.",
  "清空历史记录失败。": "Could not clear the history.",
  "已保存 PNG": "Saved PNG",
  "已复制": "Copied",
  "复制失败，请重试。": "Copy failed. Try again.",
  "保存失败，请更换位置后重试。": "Save failed. Choose another location and retry.",
  "保存已打码的 PNG": "Save redacted PNG",
  "PNG 图片": "PNG image",
  "打码渲染失败，请重试。": "Redaction rendering failed. Try again.",
  "复合打码画面失败，请重试。": "Could not compose the redacted image. Try again.",

  // Settings
  "自动保存": "Auto-saved",
  "快捷键行为": "Shortcut behavior",
  "Alt+Q 快捷键行为": "Alt+Q shortcut behavior",
  "静默擦除并复制": "Silently redact & copy",
  "打开编辑窗口": "Open editor",
  "启动与常驻": "Startup & background",
  "开机自启动": "Launch at login",
  "登录系统后自动启动墨隐，快捷键随时可用。":
    "Start InkVeil automatically at login so the shortcuts are always available.",
  "默认打码方式": "Default redaction mode",
  "原图历史与隐私": "Source history & privacy",
  "按条数": "By count",
  "按时间": "By age",
  "不删除": "Keep forever",
  "保留上限": "Retention limit",
  "保留时长": "Retention time",
  "原图含未打码敏感信息，仅存本机目录，请谨慎开启":
    "Source images may contain sensitive data and are stored only on this device. Enable with care.",
  "设置会自动保存到本机应用数据目录，不会上传。":
    "Settings are saved automatically in this device's app data folder and are never uploaded.",
  "设置失败，请检查系统权限后重试。":
    "Could not change the setting. Check system permissions and retry.",
  "设置保存失败，请重试。": "Could not save settings. Try again.",
  "读取设置失败，使用默认设置：": "Could not read settings; using defaults:",
  "语言": "Language",
  "界面语言": "Interface language",
  "跟随系统": "System",
  "中文": "中文",
  "默认跟随系统；切换后立即生效。":
    "Follows your system by default; changes apply immediately.",
  "5 条": "5 items",
  "10 条": "10 items",
  "20 条": "20 items",
  "50 条": "50 items",
  "15 分": "15 min",
  "1 小时": "1 hour",
  "24 小时": "24 hours",
  "7 天": "7 days",

  // Notices / errors
  "剪贴板中没有图片": "No image in the clipboard",
  "静默处理失败，请打开墨隐重试": "Silent redaction failed. Open InkVeil and retry.",
  "未发现疑似敏感信息，原图已同步到画布":
    "No likely sensitive information found; the source image is now on the canvas.",
  "最近一次静默处理未发现敏感信息，原图已同步到画布。":
    "The last silent run found nothing sensitive; the source image is now on the canvas.",
  "复制成功，但窗口隐藏失败，请重试。":
    "Copied successfully, but the window could not be hidden. Try again.",
  "无法隐藏窗口，请重试。": "Could not hide the window. Try again.",
  "无法显示窗口，请检查窗口权限。":
    "Could not show the window. Check window permissions.",
  "操作被系统权限拒绝，请检查权限后重试。":
    "The system denied this action. Check permissions and retry.",
  "磁盘空间不足，请更换保存位置后重试。":
    "Not enough disk space. Choose another location and retry.",
  "剪贴板图片尺寸无效": "The clipboard image has invalid dimensions.",
  "剪贴板图片数据不完整": "The clipboard image data is incomplete.",
  "无法创建图片画布": "Could not create an image canvas.",
  "PNG 编码失败": "PNG encoding failed.",
  "墨隐 InkVeil": "InkVeil",
};

type Rule = [RegExp, (match: RegExpMatchArray) => string];

const RULES: Rule[] = [
  [
    /^发现 (\d+) 处疑似敏感信息。点击候选逐条打码，或一键全码。$/,
    (m) =>
      `Found ${m[1]} likely sensitive item${m[1] === "1" ? "" : "s"}. Click a box to redact, or redact all.`,
  ],
  [
    /^已转为正式打码，剩余 (\d+) 处建议。$/,
    (m) => `Redacted. ${m[1]} suggestion${m[1] === "1" ? "" : "s"} remaining.`,
  ],
  [
    /^已忽略 1 处建议，剩余 (\d+) 处。$/,
    (m) => `Dismissed 1 suggestion. ${m[1]} remaining.`,
  ],
  [
    /^已将 (\d+) 处建议转为正式打码，可按 Ctrl\+Z 一次撤销。$/,
    (m) => `Redacted ${m[1]} suggestion${m[1] === "1" ? "" : "s"}. Press Ctrl+Z to undo.`,
  ],
  [
    /^已同步最近一次静默处理结果：(\d+) 处脱敏，可继续编辑。$/,
    (m) =>
      `Synced the last silent result: ${m[1]} redaction${m[1] === "1" ? "" : "s"}. You can keep editing.`,
  ],
  [
    /^已(智能替换|无痕抹除|马赛克) (\d+) 处敏感信息（(.+)）并写入剪贴板$/,
    (m) => {
      const labels = m[3]
        .split("、")
        .map((label) => translateCore(label))
        .join(", ");
      return `Redacted ${m[2]} sensitive item${m[2] === "1" ? "" : "s"} with ${translateCore(
        m[1],
      )} (${labels}) and copied to the clipboard.`;
    },
  ],
  [
    /^已保存 (\d+) 张原图$/,
    (m) => `Saved ${m[1]} source image${m[1] === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+) 条$/,
    (m) => `${m[1]} items`,
  ],
  [
    /^上次打码 (\d+) 处$/,
    (m) => `Last redacted ${m[1]} item${m[1] === "1" ? "" : "s"}`,
  ],
  [
    /^(.+)，快捷键 (.+)$/,
    (m) => `${translateCore(m[1])} (shortcut ${m[2]})`,
  ],
];

function translateCore(value: string): string {
  const exact = EN_TEXT[value];
  if (exact) {
    return exact;
  }
  for (const [pattern, render] of RULES) {
    const match = value.match(pattern);
    if (match) {
      return render(match);
    }
  }
  return value;
}

export function translateText(value: string, language: Language): string {
  if (language === "zh" || !HAN.test(value)) {
    return value;
  }
  const leading = value.match(/^\s*/)?.[0] ?? "";
  const trailing = value.match(/\s*$/)?.[0] ?? "";
  const core = value.slice(leading.length, value.length - trailing.length);
  const translated = translateCore(core);
  return translated === core ? value : `${leading}${translated}${trailing}`;
}

const TRANSLATABLE_ATTRIBUTES = ["title", "aria-label", "placeholder", "alt"];

export function useDocumentTranslation(language: Language): void {
  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    document.title = language === "zh" ? "墨隐 InkVeil" : "InkVeil";

    if (language === "zh") {
      return;
    }

    const sourceText = new Map<Text, string>();
    const sourceAttributes = new Map<Element, Map<string, string>>();
    let applying = false;

    const translateTextNode = (node: Text) => {
      const current = node.nodeValue ?? "";
      if (!HAN.test(current)) {
        return;
      }
      const translated = translateText(current, "en");
      if (translated === current) {
        return;
      }
      if (!sourceText.has(node)) {
        sourceText.set(node, current);
      }
      node.nodeValue = translated;
    };

    const translateAttribute = (element: Element, name: string) => {
      const current = element.getAttribute(name);
      if (!current || !HAN.test(current)) {
        return;
      }
      const translated = translateText(current, "en");
      if (translated === current) {
        return;
      }
      let originals = sourceAttributes.get(element);
      if (!originals) {
        originals = new Map();
        sourceAttributes.set(element, originals);
      }
      if (!originals.has(name)) {
        originals.set(name, current);
      }
      element.setAttribute(name, translated);
    };

    const walk = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) {
        translateTextNode(root as Text);
        return;
      }
      if (!(root instanceof Element)) {
        return;
      }
      const tag = root.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "CODE") {
        return;
      }
      TRANSLATABLE_ATTRIBUTES.forEach((name) => translateAttribute(root, name));
      root.childNodes.forEach(walk);
    };

    applying = true;
    walk(document.body);
    applying = false;

    const observer = new MutationObserver(() => {
      if (applying) {
        return;
      }
      applying = true;
      walk(document.body);
      applying = false;
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRANSLATABLE_ATTRIBUTES,
    });

    return () => {
      observer.disconnect();
      sourceText.forEach((original, node) => {
        if (node.isConnected) {
          node.nodeValue = original;
        }
      });
      sourceAttributes.forEach((attributes, element) => {
        if (element.isConnected) {
          attributes.forEach((original, name) => {
            element.setAttribute(name, original);
          });
        }
      });
    };
  }, [language]);
}
