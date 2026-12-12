export type SensitiveKind =
  | "url"
  | "api"
  | "jwt"
  | "ip"
  | "email"
  | "phone"
  | "password"
  | "path";

export type SensitiveLabel =
  | "API 地址"
  | "API Key"
  | "密钥"
  | "Token"
  | "IP"
  | "IP/端口"
  | "邮箱"
  | "手机号"
  | "密码"
  | "路径";

export type OcrBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type OcrSymbolInput = {
  text: string;
  bbox: OcrBox;
};

export type OcrWordInput = {
  text: string;
  bbox: OcrBox;
  fontName?: string;
  symbols?: OcrSymbolInput[];
};

export type OcrLineInput = {
  text: string;
  bbox: OcrBox;
  words: OcrWordInput[];
};

export type SensitiveFinding = {
  id: string;
  kind: SensitiveKind;
  label: SensitiveLabel;
  text: string;
  lineIndex: number;
  start: number;
  end: number;
  bbox: OcrBox;
  lineBbox: OcrBox;
  lineText: string;
  monospace: boolean;
  inline: boolean;
};

type CharRef = {
  word: OcrWordInput;
  offset: number;
  symbol?: OcrSymbolInput;
  symbolOffset?: number;
};

type LineView = {
  text: string;
  chars: Array<CharRef | null>;
};

type RawFinding = {
  kind: SensitiveKind;
  label: SensitiveLabel;
  priority: number;
  start: number;
  end: number;
  text: string;
};

type Matcher = {
  kind: SensitiveKind;
  label: SensitiveLabel;
  priority: number;
  expression: RegExp;
  extract?: (match: RegExpMatchArray) => { start: number; end: number } | null;
};

const SMART_LEFT_INSET = 0;
const SMART_RIGHT_OUTSET = 0;
const SMART_VERTICAL_PAD = 2;
const CJK_PATTERN = /[\u3400-\u9fff]/;
const CHINESE_FORM_LABEL =
  /(显示名称|地址|协议|策略|登录|注册|表单|输入框|按钮|菜单|设置|保存|取消|确定|模型|接口|密钥|端口|用户名|密码|重试|超时|温度|上下文|默认|状态|操作|配置|选择|名称|类型|服务|应用|对话|知识库|文件|目录|路径|快捷|历史|清除|复制|编辑|添加|删除|启用|禁用)/;
const COMMON_SECRET_VALUES = new Set([
  "changeme",
  "example",
  "examples",
  "password",
  "placeholder",
  "secret",
  "test",
  "token",
  "undefined",
  "null",
  "none",
  "yourkey",
  "yourapikey",
]);

const API_PREFIX =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xoxb-[0-9A-Za-z-]{20,})\b/g;

const API_ASSIGNMENT =
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|key)\b\s*[:=]\s*["']?([^\s"',;]+)["']?/gi;

// Chinese password labels are often rendered as their own column label, with
// the value on a following line and no `password=` prefix. When the label and
// value share a line, this rule catches the value directly.
const PASSWORD_INLINE =
  /(?:密码|口令)\s*[:：=]?\s*([^\s,，。;；]{6,128})/g;

// OCR often confuses O/0 and reads punctuation in long tokens as symbols.
// Keep the three-segment shape and the unmistakable `eyJ` header, but accept
// any non-space characters inside each segment so a noisy token is still
// covered instead of leaking into the export.
const JWT = /(?<![A-Za-z0-9_-])eyJ[^\s.]{8,}\.[^\s.]{8,}\.[^\s.]{8,}/g;

// Require a reasonably long value. This prevents a line label such as
// `BEARER` from matching the word `Bearer` that follows it as if it were the
// token itself, while still accepting opaque bearer values.
const BEARER = /\bBearer\s+([A-Za-z0-9._~+/-]{8,}=*)/gi;

// Spaces around @ and . are allowed because OCR can split an address into
// several words without changing the visible characters.
const EMAIL =
  /(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~-])([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+(?:\s*@\s*)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\s*\.\s*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)(?![A-Za-z0-9-])/g;

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;

// Capture the port together with the host so a redaction never leaves an
// orphaned ":3080" behind in the exported image.
const IPV4_PORT =
  /(?<![\d.])((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}):(\d{1,5})(?!\d)/g;
const LOCALHOST_PORT =
  /(?<![A-Za-z0-9.-])(localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{1,5})(?!\d)/gi;

// API endpoints often include a path (`/v1`, `/chat/completions`). Mask the
// complete endpoint as one unit so the path cannot survive next to a masked
// host, and so one redaction keeps the URL shape intact.
const SENSITIVE_URL = /\bhttps?:\/\/[^\s"'<>`]+/gi;

const PHONE =
  /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d(?:[-\s]?\d){8}(?!\d)/g;

const WINDOWS_USER_PATH =
  /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s]+)/gi;

const UNIX_USER_PATH = /\/(?:Users|home)\/([^/\s]+)/gi;

const IPV6_CANDIDATE = /(?<![\w:])([0-9A-Fa-f:]{2,39})(?![\w:])/g;

function isHighEntropy(value: string) {
  const clean = value.trim();
  if (clean.length < 8) {
    return false;
  }
  if (COMMON_SECRET_VALUES.has(clean.toLowerCase())) {
    return false;
  }
  if (/^[x*.-]+$/i.test(clean)) {
    return false;
  }
  const classes = [
    /[a-z]/.test(clean),
    /[A-Z]/.test(clean),
    /\d/.test(clean),
    /[^A-Za-z0-9]/.test(clean),
  ].filter(Boolean).length;
  return classes >= 2 && new Set(clean).size >= 5;
}

function isLikelyPasswordValue(value: string) {
  const clean = value.trim();
  if (clean.length < 4 || clean.length > 128) {
    return false;
  }
  if (/^[*•·.\s]+$/.test(clean)) {
    return false;
  }
  return !COMMON_SECRET_VALUES.has(clean.toLowerCase());
}

function isLikelyVersion(text: string, start: number, end: number) {
  const before = text.slice(Math.max(0, start - 16), start);
  if (/[A-Za-z]$/.test(before)) {
    return true;
  }
  return /(?:^|\W)(?:version|ver|build|release|v)\s*[:=]?\s*$/i.test(before) ||
    /(?:^|\W)v$/i.test(before) ||
    /\b(?:version|build|release)\b/i.test(before) ||
    /^\s*v\d/i.test(text.slice(start, end + 2));
}

function isValidIpv4(value: string) {
  return value.split(".").every((part) => {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const number = Number(part);
    return number >= 0 && number <= 255;
  });
}

function isValidPort(value: string) {
  if (!/^\d{1,5}$/.test(value)) {
    return false;
  }
  const port = Number(value);
  return port >= 1 && port <= 65535;
}

function isIpPort(value: string) {
  const separator = value.lastIndexOf(":");
  if (separator <= 0) {
    return false;
  }
  const host = value.slice(0, separator);
  const port = value.slice(separator + 1);
  if (!isValidPort(port)) {
    return false;
  }
  return host.toLowerCase() === "localhost" || isValidIpv4(host);
}

function isSensitiveUrl(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return host === "localhost" || isValidIpv4(host);
  } catch {
    return false;
  }
}

function isValidIpv6(value: string) {
  if (!value.includes(":") || value.includes(":::")) {
    return false;
  }
  const compressed = value.includes("::");
  const halves = value.split("::");
  if (halves.length > 2) {
    return false;
  }
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const groups = [...head, ...tail];
  if (groups.some((group) => !/^[0-9A-Fa-f]{1,4}$/.test(group))) {
    return false;
  }
  if (compressed) {
    return groups.length > 0 && groups.length < 8;
  }
  return groups.length === 8;
}

function isLikelyEmail(value: string) {
  const compact = value.replace(/\s+/g, "");
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(compact);
}

function buildLineView(line: OcrLineInput): LineView {
  const words = line.words
    .filter((word) => word.text.trim().length > 0)
    .slice()
    .sort((a, b) => a.bbox.x - b.bbox.x || a.bbox.y - b.bbox.y);
  if (words.length === 0) {
    return { text: line.text, chars: [] };
  }

  const totalChars = words.reduce(
    (sum, word) => sum + word.text.replace(/\s+/g, "").length,
    0,
  );
  const totalWidth = words.reduce((sum, word) => sum + word.bbox.w, 0);
  const averageCharWidth = totalWidth / Math.max(1, totalChars);
  // OCR sometimes splits a long token (API keys, JWTs) at a wide glyph or a
  // detected letter boundary. On security-token lines, keep adjacent words
  // glued together so a prefix / assignment rule cannot stop mid-secret.
  const tokenLine = /\b(?:api[_-]?key|token|secret|password|authorization|bearer|sk-)/i.test(
    words.map((word) => word.text).join(" "),
  );
  // Only treat a gap as a real word separator when it is clearly wider than
  // one glyph; otherwise keep the token contiguous so rules and bboxes do not
  // truncate in the middle of a secret.
  const gapThreshold = Math.max(2, averageCharWidth * 0.9);

  let text = "";
  const chars: Array<CharRef | null> = [];
  let previousRight: number | null = null;

  for (const word of words) {
    const clean = word.text.replace(/\s+/g, "");
    if (clean.length === 0) {
      continue;
    }
    if (previousRight !== null) {
      const gap = word.bbox.x - previousRight;
      if (!tokenLine && gap > gapThreshold) {
        text += " ";
        chars.push(null);
      }
    }

    // Tesseract exposes per-symbol boxes. Use them when they line up with the
    // word text so a bbox can be anchored to the exact first/last glyph instead
    // of interpolating across a whole `API_KEY=secret` token.
    const symbolChars: Array<{
      symbol: OcrSymbolInput;
      symbolOffset: number;
    }> = [];
    for (const symbol of word.symbols ?? []) {
      const symbolText = symbol.text.replace(/\s+/g, "");
      for (let index = 0; index < symbolText.length; index += 1) {
        symbolChars.push({ symbol, symbolOffset: index });
      }
    }
    const useSymbols = symbolChars.length === clean.length;

    for (let index = 0; index < clean.length; index += 1) {
      text += clean[index];
      const symbolChar = useSymbols ? symbolChars[index] : null;
      chars.push({
        word,
        offset: index,
        symbol: symbolChar?.symbol,
        symbolOffset: symbolChar?.symbolOffset,
      });
    }
    previousRight = word.bbox.x + word.bbox.w;
  }

  return { text, chars };
}

function bboxForRange(
  line: OcrLineInput,
  chars: Array<CharRef | null>,
  start: number,
  end: number,
  extendToWordEnd = false,
): OcrBox | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (let index = start; index < end; index += 1) {
    const charRef = chars[index];
    if (!charRef) {
      continue;
    }
    const { word, offset, symbol, symbolOffset } = charRef;
    const length = symbol
      ? Math.max(1, symbol.text.replace(/\s+/g, "").length)
      : Math.max(1, word.text.replace(/\s+/g, "").length);
    const startRatio = (symbol ? symbolOffset ?? 0 : offset) / length;
    const endRatio = ((symbol ? symbolOffset ?? 0 : offset) + 1) / length;
    const box = symbol?.bbox ?? word.bbox;
    const charLeft = box.x + box.w * startRatio;
    const charRight = box.x + box.w * endRatio;
    left = Math.min(left, charLeft);
    right = Math.max(right, charRight);
    top = Math.min(top, word.bbox.y);
    bottom = Math.max(bottom, word.bbox.y + word.bbox.h);
  }

  if (!Number.isFinite(left)) {
    left = line.bbox.x;
    top = line.bbox.y;
    right = line.bbox.x + line.bbox.w;
    bottom = line.bbox.y + line.bbox.h;
  }

  if (extendToWordEnd && end > start) {
    const last = chars[end - 1];
    if (last) {
      right = Math.max(right, last.word.bbox.x + last.word.bbox.w);
      top = Math.min(top, last.word.bbox.y);
      bottom = Math.max(bottom, last.word.bbox.y + last.word.bbox.h);
    }
  }

  return {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.max(1, Math.round(right - left)),
    h: Math.max(1, Math.round(bottom - top)),
  };
}

function clampBox(box: OcrBox, width: number, height: number): OcrBox {
  const x = Math.max(0, Math.min(box.x, width - 1));
  const y = Math.max(0, Math.min(box.y, height - 1));
  return {
    x,
    y,
    w: Math.max(1, Math.min(box.x + box.w, width) - x),
    h: Math.max(1, Math.min(box.y + box.h, height) - y),
  };
}

function collect(
  line: OcrLineInput,
  view: LineView,
  matcher: Matcher,
): RawFinding[] {
  const results: RawFinding[] = [];
  for (const match of view.text.matchAll(matcher.expression)) {
    if (match.index === undefined) {
      continue;
    }
    const extracted = matcher.extract?.(match);
    if (!extracted) {
      continue;
    }
    if (extracted.start < 0 || extracted.end <= extracted.start) {
      continue;
    }
    const text = view.text.slice(extracted.start, extracted.end).trim();
    if (!text) {
      continue;
    }
    const bbox = bboxForRange(line, view.chars, extracted.start, extracted.end);
    if (!bbox) {
      continue;
    }
    results.push({
      kind: matcher.kind,
      label: matcher.label,
      priority: matcher.priority,
      start: extracted.start,
      end: extracted.end,
      text,
    });
  }
  return results;
}

function makeMatchers(): Matcher[] {
  return [
    {
      kind: "jwt",
      label: "Token",
      priority: 100,
      expression: JWT,
      extract: (match) => ({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      }),
    },
    {
      kind: "jwt",
      label: "Token",
      priority: 99,
      expression: BEARER,
      extract: (match) => {
        const token = match[1];
        if (!token) {
          return null;
        }
        const relative = match[0].lastIndexOf(token);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + token.length,
        };
      },
    },
    {
      kind: "api",
      label: "API Key",
      priority: 95,
      expression: API_PREFIX,
      extract: (match) => ({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      }),
    },
    {
      kind: "api",
      label: "密钥",
      priority: 94,
      expression: API_ASSIGNMENT,
      extract: (match) => {
        const value = match[1];
        if (!value || !isHighEntropy(value)) {
          return null;
        }
        const relative = match[0].lastIndexOf(value);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + value.length,
        };
      },
    },
    {
      kind: "password",
      label: "密码",
      priority: 96,
      expression: PASSWORD_INLINE,
      extract: (match) => {
        const value = match[1];
        if (!value || !isLikelyPasswordValue(value)) {
          return null;
        }
        const relative = match[0].lastIndexOf(value);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + value.length,
        };
      },
    },
    {
      kind: "path",
      label: "路径",
      priority: 85,
      expression: WINDOWS_USER_PATH,
      extract: (match) => {
        const username = match[1];
        if (!username) {
          return null;
        }
        const relative = match[0].lastIndexOf(username);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + username.length,
        };
      },
    },
    {
      kind: "path",
      label: "路径",
      priority: 84,
      expression: UNIX_USER_PATH,
      extract: (match) => {
        const username = match[1];
        if (!username) {
          return null;
        }
        const relative = match[0].lastIndexOf(username);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + username.length,
        };
      },
    },
    {
      kind: "url",
      label: "API 地址",
      priority: 82,
      expression: SENSITIVE_URL,
      extract: (match) => {
        const value = match[0];
        if (!isSensitiveUrl(value)) {
          return null;
        }
        return {
          start: match.index ?? 0,
          end: (match.index ?? 0) + value.length,
        };
      },
    },
    {
      kind: "email",
      label: "邮箱",
      priority: 80,
      expression: EMAIL,
      extract: (match) => {
        const email = match[1];
        if (!email || !isLikelyEmail(email)) {
          return null;
        }
        return {
          start: match.index ?? 0,
          end: (match.index ?? 0) + match[0].length,
        };
      },
    },
    {
      kind: "ip",
      label: "IP/端口",
      priority: 77,
      expression: IPV4_PORT,
      extract: (match) => {
        const value = match[0];
        if (!isIpPort(value)) {
          return null;
        }
        return {
          start: match.index ?? 0,
          end: (match.index ?? 0) + value.length,
        };
      },
    },
    {
      kind: "ip",
      label: "IP/端口",
      priority: 76,
      expression: LOCALHOST_PORT,
      extract: (match) => {
        const value = match[0];
        if (!isIpPort(value)) {
          return null;
        }
        return {
          start: match.index ?? 0,
          end: (match.index ?? 0) + value.length,
        };
      },
    },
    {
      kind: "ip",
      label: "IP",
      priority: 75,
      expression: IPV4,
      extract: (match) => {
        const value = match[0];
        if (!isValidIpv4(value)) {
          return null;
        }
        return {
          start: match.index ?? 0,
          end: (match.index ?? 0) + value.length,
        };
      },
    },
    {
      kind: "ip",
      label: "IP",
      priority: 74,
      expression: IPV6_CANDIDATE,
      extract: (match) => {
        const value = match[1];
        if (!value || !isValidIpv6(value)) {
          return null;
        }
        const relative = match[0].lastIndexOf(value);
        return {
          start: (match.index ?? 0) + relative,
          end: (match.index ?? 0) + relative + value.length,
        };
      },
    },
    {
      kind: "phone",
      label: "手机号",
      priority: 60,
      expression: PHONE,
      extract: (match) => ({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      }),
    },
  ];
}

function overlaps(a: RawFinding, b: RawFinding) {
  return a.start < b.end && b.start < a.end;
}

type MonoWidth = { text: string; width: number };

function collectMonoWidths(lines: OcrLineInput[]): MonoWidth[] {
  return lines.flatMap((line) =>
    line.words.flatMap((word) =>
      (word.symbols ?? [])
        .filter((symbol) => /[A-Za-z0-9]/.test(symbol.text))
        .map((symbol) => ({ text: symbol.text, width: symbol.bbox.w }))
        .filter((sample) => sample.width > 0),
    ),
  );
}

function looksLikeChineseFormUi(lines: OcrLineInput[]): boolean {
  const cjkLines = lines.filter((line) => CJK_PATTERN.test(line.text));
  if (cjkLines.length === 0) {
    return false;
  }
  const labelled = cjkLines.filter((line) =>
    CHINESE_FORM_LABEL.test(line.text),
  ).length;
  const colonLabels = cjkLines.filter((line) =>
    /[：:]\s*$/.test(line.text),
  ).length;
  return labelled >= 1 && (cjkLines.length >= 2 || colonLabels >= 1);
}

function detectMonospace(line: OcrLineInput, lines: OcrLineInput[]): boolean {
  // A visible Chinese form is a strong signal for a UI font, not a terminal.
  // Never let a short code-looking value switch the whole line to Consolas.
  if (looksLikeChineseFormUi(lines)) {
    return false;
  }

  const fontNames = lines.flatMap((candidate) =>
    candidate.words.map((word) => word.fontName ?? ""),
  );
  if (fontNames.some((name) => /mono|consol|courier|terminal|code/i.test(name))) {
    return true;
  }
  if (fontNames.some((name) => /segoe|yahei|pingfang|arial|helvetica|sans/i.test(name))) {
    return false;
  }

  const peers = [
    line,
    ...lines.filter(
      (other) =>
        other !== line &&
        Math.abs(other.bbox.h - line.bbox.h) <=
          Math.max(4, line.bbox.h * 0.3),
    ),
  ];
  const samples = collectMonoWidths(peers);
  if (samples.length < 8) {
    return false;
  }
  const widths = samples.map((sample) => sample.width);
  const mean = widths.reduce((sum, width) => sum + width, 0) / widths.length;
  if (mean <= 0) {
    return false;
  }
  const variance =
    widths.reduce((sum, width) => sum + (width - mean) ** 2, 0) / widths.length;
  const cv = Math.sqrt(variance) / mean;
  const spread = (Math.max(...widths) - Math.min(...widths)) / mean;
  if (cv > 0.16 || spread > 0.42) {
    return false;
  }

  // A real monospace grid keeps narrow and wide glyphs on the same advance.
  const narrow = samples
    .filter((sample) => /[il1t]/.test(sample.text))
    .map((sample) => sample.width);
  const wide = samples
    .filter((sample) => /[mw0M]/.test(sample.text))
    .map((sample) => sample.width);
  if (narrow.length === 0 || wide.length === 0) {
    return false;
  }
  const average = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const narrowMean = average(narrow);
  const wideMean = average(wide);
  if (Math.abs(narrowMean - wideMean) > Math.max(0.85, mean * 0.08)) {
    return false;
  }
  return true;
}

function isInlineFinding(view: LineView, start: number): boolean {
  const prefix = view.text.slice(0, start);
  return /[=:]\s*["']?\s*$/.test(prefix) || /[\\/]\s*$/.test(prefix);
}

function smartFindingBox(
  raw: OcrBox,
  imageWidth: number,
  imageHeight: number,
): OcrBox {
  const x = raw.x + SMART_LEFT_INSET;
  const y = raw.y - SMART_VERTICAL_PAD;
  const right = raw.x + raw.w + SMART_RIGHT_OUTSET;
  const bottom = raw.y + raw.h + SMART_VERTICAL_PAD;
  return clampBox(
    {
      x,
      y,
      w: Math.max(1, right - x),
      h: Math.max(1, bottom - y),
    },
    imageWidth,
    imageHeight,
  );
}

function isPasswordLabelText(text: string) {
  const normalized = text.trim().replace(/[：:]$/g, "").trim();
  return /^(密码|口令|password|passwd|pwd)$/i.test(normalized);
}

function isPasswordValueWord(text: string) {
  return !isPasswordLabelText(text) && isLikelyPasswordValue(text);
}

function addLabeledPasswordFindings(
  lines: OcrLineInput[],
  findings: SensitiveFinding[],
  imageWidth: number,
  imageHeight: number,
) {
  const labels: Array<{ lineIndex: number; word: OcrWordInput }> = [];
  lines.forEach((line, lineIndex) => {
    for (const word of line.words) {
      if (isPasswordLabelText(word.text)) {
        labels.push({ lineIndex, word });
      }
    }
  });

  const usedValues = new Set<string>();
  for (const label of labels) {
    let best:
      | {
          lineIndex: number;
          word: OcrWordInput;
          score: number;
        }
      | null = null;

    lines.forEach((targetLine, targetIndex) => {
      if (targetIndex === label.lineIndex) {
        return;
      }
      for (const word of targetLine.words) {
        const value = word.text.trim();
        if (!isPasswordValueWord(value)) {
          continue;
        }
        const gap = word.bbox.y - (label.word.bbox.y + label.word.bbox.h);
        if (gap < -1 || gap > Math.max(120, label.word.bbox.h * 5)) {
          continue;
        }
        const overlap =
          Math.min(word.bbox.x + word.bbox.w, label.word.bbox.x + label.word.bbox.w) -
          Math.max(word.bbox.x, label.word.bbox.x);
        if (overlap < Math.min(word.bbox.w, label.word.bbox.w) * 0.35) {
          continue;
        }
        const score = gap + Math.abs(word.bbox.x - label.word.bbox.x);
        if (!best || score < best.score) {
          best = { lineIndex: targetIndex, word, score };
        }
      }
    });

    const selected = best as
      | { lineIndex: number; word: OcrWordInput; score: number }
      | null;
    if (!selected) {
      continue;
    }
    const targetLine = lines[selected.lineIndex];
    const value = selected.word.text.trim();
    const key = `${selected.lineIndex}:${value}`;
    if (usedValues.has(key)) {
      continue;
    }
    const alreadyCovered = findings.some(
      (finding) =>
        finding.lineIndex === selected.lineIndex &&
        finding.bbox.x <= selected.word.bbox.x + selected.word.bbox.w &&
        finding.bbox.x + finding.bbox.w >= selected.word.bbox.x,
    );
    if (alreadyCovered) {
      continue;
    }
    const localStart = targetLine.text.indexOf(value);
    const start = localStart >= 0 ? localStart : 0;
    const end = localStart >= 0 ? localStart + value.length : value.length;
    findings.push({
      id: `scan-${selected.lineIndex}-password-label-${start}-${end}`,
      kind: "password",
      label: "密码",
      text: value,
      lineIndex: selected.lineIndex,
      start,
      end,
      bbox: smartFindingBox(selected.word.bbox, imageWidth, imageHeight),
      lineBbox: clampBox(targetLine.bbox, imageWidth, imageHeight),
      lineText: targetLine.text,
      monospace: detectMonospace(targetLine, lines),
      inline: false,
    });
    usedValues.add(key);
  }
}

function isLikelyStandaloneSecret(value: string) {
  const clean = value.trim();
  if (clean.length < 8 || clean.length > 64) {
    return false;
  }
  if (/\s/.test(clean)) {
    return false;
  }
  if (/^https?:\/\//i.test(clean) || /[\\/]/.test(clean)) {
    return false;
  }
  if (/^v?\d+(?:\.\d+){2,}(?:[-+].*)?$/i.test(clean)) {
    return false;
  }
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      clean,
    ) ||
    /^[0-9a-f]{32,64}$/i.test(clean)
  ) {
    return false;
  }
  if (COMMON_SECRET_VALUES.has(clean.toLowerCase())) {
    return false;
  }
  const classes = [
    /[a-z]/.test(clean),
    /[A-Z]/.test(clean),
    /\d/.test(clean),
    /[^A-Za-z0-9]/.test(clean),
  ].filter(Boolean).length;
  return classes >= 3;
}

function addStandalonePasswordFindings(
  lines: OcrLineInput[],
  findings: SensitiveFinding[],
  imageWidth: number,
  imageHeight: number,
) {
  lines.forEach((line, lineIndex) => {
    if (line.words.length === 0) {
      return;
    }
    const candidates =
      line.words.length === 1
        ? line.words
        : [line.words[0], line.words[line.words.length - 1]];
    for (const word of candidates) {
      const value = word.text.trim();
      if (!isLikelyStandaloneSecret(value)) {
        continue;
      }
      const alreadyCovered = findings.some(
        (finding) =>
          finding.lineIndex === lineIndex &&
          Math.min(
            finding.bbox.x + finding.bbox.w,
            word.bbox.x + word.bbox.w,
          ) > Math.max(finding.bbox.x, word.bbox.x),
      );
      if (alreadyCovered) {
        continue;
      }
      const localStart = line.text.indexOf(value);
      const start = localStart >= 0 ? localStart : 0;
      const end = localStart >= 0 ? localStart + value.length : value.length;
      findings.push({
        id: `scan-${lineIndex}-password-standalone-${start}-${end}`,
        kind: "password",
        label: "密码",
        text: value,
        lineIndex,
        start,
        end,
        bbox: smartFindingBox(word.bbox, imageWidth, imageHeight),
        lineBbox: clampBox(line.bbox, imageWidth, imageHeight),
        lineText: line.text,
        monospace: detectMonospace(line, lines),
        inline: false,
      });
    }
  });
}

export function findSensitiveFindings(
  lines: OcrLineInput[],
  imageWidth: number,
  imageHeight: number,
): SensitiveFinding[] {
  if (imageWidth <= 0 || imageHeight <= 0) {
    return [];
  }
  const matchers = makeMatchers();
  const findings: SensitiveFinding[] = [];

  lines.forEach((line, lineIndex) => {
    const view = buildLineView(line);
    const raw: RawFinding[] = [];
    for (const matcher of matchers) {
      const matches = collect(line, view, matcher);
      for (const match of matches) {
        if (
          match.kind === "email" &&
          !isLikelyEmail(
            view.text.slice(match.start, match.end).replace(/\s+/g, ""),
          )
        ) {
          continue;
        }
        if (match.kind === "ip" && isIpPort(match.text)) {
          raw.push(match);
          continue;
        }
        if (match.kind === "ip" && match.text.includes(".")) {
          if (!isValidIpv4(match.text)) {
            continue;
          }
          if (isLikelyVersion(view.text, match.start, match.end)) {
            continue;
          }
        }
        if (match.kind === "ip" && match.text.includes(":")) {
          if (!isValidIpv6(match.text)) {
            continue;
          }
        }
        raw.push(match);
      }
    }

    raw.sort((a, b) => a.start - b.start || b.priority - a.priority);
    const accepted: RawFinding[] = [];
    for (const candidate of raw) {
      const overlapIndex = accepted.findIndex((item) => overlaps(item, candidate));
      if (overlapIndex === -1) {
        accepted.push(candidate);
        continue;
      }
      const existing = accepted[overlapIndex];
      const candidateIsBetter =
        candidate.priority > existing.priority ||
        (candidate.priority === existing.priority &&
          candidate.end - candidate.start > existing.end - existing.start);
      if (candidateIsBetter) {
        accepted[overlapIndex] = candidate;
      }
    }

    for (const finding of accepted) {
      const bbox = bboxForRange(
        line,
        view.chars,
        finding.start,
        finding.end,
        finding.kind === "api" || finding.kind === "jwt",
      );
      if (!bbox) {
        continue;
      }
      findings.push({
        id: `scan-${lineIndex}-${finding.kind}-${finding.start}-${finding.end}`,
        kind: finding.kind,
        label: finding.label,
        text: finding.text,
        lineIndex,
        start: finding.start,
        end: finding.end,
        bbox: smartFindingBox(bbox, imageWidth, imageHeight),
        lineBbox: clampBox(line.bbox, imageWidth, imageHeight),
        lineText: line.text,
        monospace: detectMonospace(line, lines),
        inline: isInlineFinding(view, finding.start),
      });
    }
  });

  addLabeledPasswordFindings(lines, findings, imageWidth, imageHeight);
  addStandalonePasswordFindings(lines, findings, imageWidth, imageHeight);

  return findings;
}
