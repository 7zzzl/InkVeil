/**
 * Shared, deterministic redaction renderer.
 *
 * This module is the single source of truth for both the on-screen composite
 * and the full-resolution export. It never reads display zoom, pan, or random
 * state, so a given image + redaction list always renders identically.
 */

export type RedactionMode = "smart_replace" | "erase" | "mosaic";

export type RedactionRuleType =
  | "url"
  | "ip_port"
  | "ip"
  | "api_key"
  | "jwt"
  | "email"
  | "phone"
  | "password"
  | "path_user"
  | "manual";

export type Redaction = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  mode: RedactionMode;
  /** Optional semantic hint used by smart_replace to pick example text. */
  ruleType?: RedactionRuleType;
  /** Original sensitive text, used to avoid drawing an identical example. */
  text?: string;
  source?: "manual" | "ocr";
  /** Original OCR line, used for baseline and font calibration. */
  lineBbox?: Rect;
  /** Full OCR line text, used to measure real glyph height and descent. */
  lineText?: string;
  /** True when the OCR line uses a fixed-width code/terminal font. */
  monospace?: boolean;
  /** True for a value that follows a prefix such as `API_KEY=`. */
  inline?: boolean;
};

type Rect = { x: number; y: number; w: number; h: number };
type RGB = { r: number; g: number; b: number };
type BorderSample = { color: RGB; variance: number };
type InkSample = {
  inkColor: RGB;
  inkTop: number;
  inkBottom: number;
  inkHeight: number;
};

type SourceImage = ImageBitmap | HTMLCanvasElement;

const MONO_FONT =
  'Consolas, "Cascadia Mono", ui-monospace, Menlo, monospace';
const SANS_FONT =
  '"Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';

const INK_THRESHOLD = 42;
const MANUAL_VARIANCE_LIMIT = 1000;
const BACKGROUND_COLUMN_THRESHOLD = 24;
const INLINE_REFLOW_VARIANCE_LIMIT = 900;
const INLINE_TAIL_GAP = 1;
const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 48;

const SMART_TEXTS: Record<
  Exclude<RedactionRuleType, "manual" | "api_key" | "jwt">,
  string[]
> = {
  email: ["example@xxx.com", "user@xxx.com", "test@xx.co", "xxx@x.co"],
  phone: ["13800008888", "138000088", "138xxxx"],
  password: ["12345678", "123456", "123"],
  url: [
    "http://127.0.0.1:8080/api",
    "http://192.168.1.100:8080/api",
    "http://localhost:11434/api",
    "http://127.0.0.1/api",
    "http://localhost/api",
  ],
  ip_port: ["192.168.1.1:8080", "127.0.0.1:8080", "10.0.0.1:80"],
  ip: ["192.0.2.1", "127.0.0.1", "10.0.0.1"],
  path_user: [
    "administrator",
    "developer",
    "username",
    "account",
    "myuser",
    "user01",
    "user1",
    "user",
    "dev",
  ],
};

export function renderRedactedCanvas(
  source: SourceImage,
  redactions: Redaction[],
  options: { scale?: number } = {},
): HTMLCanvasElement {
  const width = Math.max(1, source.width);
  const height = Math.max(1, source.height);
  const scale = Math.min(3, Math.max(0.25, options.scale ?? 1));
  const output = document.createElement("canvas");
  output.width = Math.max(1, Math.round(width * scale));
  output.height = Math.max(1, Math.round(height * scale));
  const outputContext = output.getContext("2d");
  if (!outputContext) {
    throw new Error("无法创建导出画布");
  }
  outputContext.imageSmoothingEnabled = true;
  outputContext.imageSmoothingQuality = "high";
  outputContext.setTransform(scale, 0, 0, scale, 0, 0);
  outputContext.drawImage(source, 0, 0);

  if (redactions.length === 0) {
    return output;
  }

  // Snapshot the original pixels. Sampling from the output would make a later
  // box read an earlier redaction, which would break determinism and create
  // visible color drift between preview and export.
  const sampling = document.createElement("canvas");
  sampling.width = width;
  sampling.height = height;
  const samplingContext = sampling.getContext("2d", {
    willReadFrequently: true,
  });
  if (!samplingContext) {
    throw new Error("无法创建取样画布");
  }
  samplingContext.drawImage(source, 0, 0);

  for (const redaction of redactions) {
    const rect = clampRect(redaction, width, height);
    if (rect.w < 1 || rect.h < 1) {
      continue;
    }
    paintRedaction(
      outputContext,
      samplingContext,
      width,
      height,
      rect,
      redaction,
    );
  }
  return output;
}

function paintRedaction(
  output: CanvasRenderingContext2D,
  sampling: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
  redaction: Redaction,
) {
  switch (redaction.mode) {
    case "mosaic":
      paintMosaic(output, sampling, rect, redaction.id);
      break;
    case "erase":
      paintErase(output, sampling, imageWidth, imageHeight, rect);
      break;
    case "smart_replace":
    default:
      paintSmartReplace(output, sampling, imageWidth, imageHeight, rect, redaction);
      break;
  }
}

function paintErase(
  output: CanvasRenderingContext2D,
  sampling: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
) {
  const border = sampleBorder(sampling, imageWidth, imageHeight, rect);
  const expanded = expandClamped(rect, 1, imageWidth, imageHeight);
  output.fillStyle = rgb(border.color);
  output.fillRect(expanded.x, expanded.y, expanded.w, expanded.h);
}

function paintSmartReplace(
  output: CanvasRenderingContext2D,
  sampling: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
  redaction: Redaction,
) {
  const background = sampleSmartBackground(
    sampling,
    imageWidth,
    imageHeight,
    rect,
  );

  // Only a manual selection may fall back to mosaic. Every OCR-derived
  // single-line redaction must render the chosen smart replacement even when
  // the surrounding screenshot is busy or colorful.
  const isAutomatic = redaction.source === "ocr" || Boolean(redaction.lineBbox);
  const tallMultiLine = rect.h > 80 && rect.h / Math.max(1, rect.w) > 0.6;
  if (
    !isAutomatic &&
    (background.variance > MANUAL_VARIANCE_LIMIT || tallMultiLine)
  ) {
    paintMosaic(output, sampling, rect, redaction.id);
    return;
  }

  const ink = sampleInk(
    sampling,
    rect,
    redaction.lineBbox,
    background.color,
  );
  const line = redaction.lineBbox
    ? clampBoxToImage(redaction.lineBbox, imageWidth, imageHeight)
    : null;
  const clean = line
    ? snapCleanBounds(
        sampling,
        rect,
        line,
        background.color,
        imageHeight,
      )
    : { left: rect.x, right: rect.x + rect.w, textLeft: rect.x };
  const isUrlRedaction = redaction.ruleType === "url";

  const fontFamily = redaction.monospace ? MONO_FONT : SANS_FONT;
  const font = calibrateText(
    output,
    ink.inkHeight,
    fontFamily,
    redaction.lineText,
  );
  const lineInk = line
    ? findLineTextInk(
        sampling,
        line,
        background.color,
        imageWidth,
        imageHeight,
      )
    : null;
  const adjacent = line
    ? sampleAdjacentInk(
        sampling,
        line,
        clean.left,
        clean.right,
        background.color,
        fontFamily,
        imageWidth,
        imageHeight,
      )
    : null;

  const trailingCaretRight =
    isUrlRedaction && line
      ? findTrailingCaretRight(
          sampling,
          line,
          clean.right,
          background.color,
          imageWidth,
          imageHeight,
        )
      : null;
  const eraseRight = isUrlRedaction
    ? Math.max(clean.right, lineInk?.right ?? 0, trailingCaretRight ?? 0)
    : clean.right;
  const cleanWidth = Math.max(1, eraseRight - clean.left);

  const baseFontSize = adjacent?.fontSize ?? font.fontSize;
  // Integer metrics and pixel-snapped coordinates keep canvas text from
  // picking up a permanent half-pixel blur.
  const fontSize = Math.round(
    isUrlRedaction ? baseFontSize * 1.15 : baseFontSize,
  );
  const textAlpha = isUrlRedaction ? 1 : 0.91;
  output.font = `400 ${fontSize}px ${fontFamily}`;
  output.textAlign = "left";
  output.textBaseline = "alphabetic";

  const availableWidth = Math.max(1, cleanWidth - 2);
  const text = pickSmartText(
    output,
    redaction.ruleType ?? "manual",
    availableWidth,
    redaction.text,
  );
  const textWidth = output.measureText(text).width;
  // Inline values start at the left edge of the blank gap after their prefix,
  // not at its midpoint. The gap midpoint is only the erase centre. Password
  // masks use the original glyph box so every character keeps its slot width.
  const textLeft =
    redaction.ruleType === "password"
      ? rect.x
      : redaction.inline
        ? Math.min(clean.textLeft, rect.x - 2)
        : clean.left;
  const tailRect =
    !isUrlRedaction && line && lineInk && lineInk.right > clean.right + 2
      ? {
          x: clean.right,
          y: line.y,
          w: lineInk.right - clean.right,
          h: line.h,
        }
      : null;
  const reflow =
    !isUrlRedaction &&
    redaction.ruleType !== "password" &&
    Boolean(line && tailRect) &&
    background.variance <= INLINE_REFLOW_VARIANCE_LIMIT &&
    textWidth < cleanWidth - 0.5 &&
    Boolean(lineInk) &&
    lineInk!.right > clean.right + 2;
  const center =
    !reflow &&
    redaction.ruleType === "path_user" &&
    textWidth < availableWidth - 1;

  if (reflow && line && tailRect) {
    const tail = captureTail(sampling, tailRect);
    if (tail) {
      output.fillStyle = rgb(background.color);
      output.fillRect(
        Math.round(clean.left),
        Math.round(line.y),
        Math.max(1, Math.round(lineInk!.right - clean.left)),
        Math.round(line.h),
      );
      output.globalAlpha = textAlpha;
      output.fillStyle = rgb(ink.inkColor);
      output.fillText(
        text,
        Math.round(textLeft),
        Math.round(adjacent?.baseline ?? ink.inkBottom),
      );
      output.globalAlpha = 1;
      const newRight = textLeft + textWidth + INLINE_TAIL_GAP;
      if (newRight + tail.width <= imageWidth + 0.5) {
        output.drawImage(tail, newRight, line.y);
      }
      return;
    }
  }

  const eraseTop = line?.y ?? rect.y;
  const eraseHeight = line?.h ?? rect.h;
  const eraseLeft = Math.round(clean.left);
  const eraseWidth = Math.max(1, Math.round(cleanWidth));
  output.fillStyle = rgb(background.color);
  output.fillRect(
    eraseLeft,
    Math.round(eraseTop),
    eraseWidth,
    Math.round(eraseHeight),
  );
  output.globalAlpha = textAlpha;
  output.fillStyle = rgb(ink.inkColor);
  const drawX = Math.round(center ? eraseLeft + eraseWidth / 2 : textLeft);
  const drawY = Math.round(
    adjacent?.baseline ??
      (redaction.lineText ? ink.inkBottom - font.descent : ink.inkBottom),
  );
  output.fillText(text, drawX, drawY);
  output.globalAlpha = 1;
}

function sampleSmartBackground(
  context: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
): BorderSample {
  const colors: RGB[] = [];
  const strips = [
    {
      y: Math.max(0, rect.y - 2),
      h: Math.max(0, Math.min(2, rect.y)),
    },
    {
      y: Math.min(imageHeight, rect.y + rect.h),
      h: Math.max(
        0,
        Math.min(2, imageHeight - Math.min(imageHeight, rect.y + rect.h)),
      ),
    },
  ];

  for (const strip of strips) {
    if (strip.h <= 0 || rect.w <= 0) {
      continue;
    }
    const data = context.getImageData(rect.x, strip.y, rect.w, strip.h).data;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 3] < 24) {
        continue;
      }
      colors.push({ r: data[offset], g: data[offset + 1], b: data[offset + 2] });
    }
  }

  if (colors.length < 12) {
    return sampleBorder(context, imageWidth, imageHeight, rect);
  }

  const initial = {
    r: median(colors.map((item) => item.r)),
    g: median(colors.map((item) => item.g)),
    b: median(colors.map((item) => item.b)),
  };
  const ranked = colors
    .map((color) => ({ color, distance: colorDistance(color, initial) }))
    .sort((a, b) => a.distance - b.distance);
  const kept = ranked.slice(0, Math.max(6, Math.ceil(ranked.length * 0.75)));
  const color = {
    r: median(kept.map((item) => item.color.r)),
    g: median(kept.map((item) => item.color.g)),
    b: median(kept.map((item) => item.color.b)),
  };
  const variance =
    kept.reduce((sum, item) => sum + colorDistance(item.color, color) ** 2, 0) /
    Math.max(1, kept.length * 3);
  return { color, variance };
}

function sampleInk(
  context: CanvasRenderingContext2D,
  rect: Rect,
  lineBbox: Rect | undefined,
  background: RGB,
): InkSample {
  const region = clampBoxToImage(
    lineBbox ?? rect,
    context.canvas.width,
    context.canvas.height,
  );
  const data = context.getImageData(region.x, region.y, region.w, region.h).data;
  const rowCounts = new Uint32Array(region.h);
  const selectionColors: Array<RGB & { distance: number }> = [];
  const regionColors: Array<RGB & { distance: number }> = [];

  for (let y = 0; y < region.h; y += 1) {
    let offset = y * region.w * 4;
    for (let x = 0; x < region.w; x += 1) {
      if (data[offset + 3] < 32) {
        offset += 4;
        continue;
      }
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      const distance = Math.sqrt(
        (red - background.r) ** 2 +
          (green - background.g) ** 2 +
          (blue - background.b) ** 2,
      );
      if (distance > INK_THRESHOLD) {
        rowCounts[y] += 1;
        const pixel = { r: red, g: green, b: blue, distance };
        regionColors.push(pixel);
        const globalX = region.x + x;
        const globalY = region.y + y;
        if (
          globalX >= rect.x &&
          globalX < rect.x + rect.w &&
          globalY >= rect.y &&
          globalY < rect.y + rect.h
        ) {
          selectionColors.push(pixel);
        }
      }
      offset += 4;
    }
  }

  // Horizontal projection: find the rows that actually carry ink instead of
  // trimming 10%–90% quantiles (which made pure digit rows shrink).
  let peak = 0;
  for (let y = 0; y < rowCounts.length; y += 1) {
    peak = Math.max(peak, rowCounts[y]);
  }
  const minimumRowCount = Math.max(2, Math.floor(peak * 0.1));
  let first = -1;
  let last = -1;
  for (let y = 0; y < region.h; y += 1) {
    if (rowCounts[y] >= minimumRowCount) {
      if (first < 0) {
        first = y;
      }
      last = y;
    }
  }

  let inkTop = region.y + region.h * 0.18;
  let inkBottom = region.y + region.h * 0.82;
  if (first >= 0 && last >= first) {
    inkTop = region.y + first;
    inkBottom = region.y + last + 1;
  }
  const inkHeight = Math.max(4, inkBottom - inkTop);

  const colors = selectionColors.length > 0 ? selectionColors : regionColors;
  let inkColor: RGB;
  if (colors.length > 0) {
    colors.sort((a, b) => b.distance - a.distance);
    // Use the 12%–25% distance band, not only the deepest core pixels. This
    // keeps the fill dark enough to read but avoids the hard black look.
    const start = Math.min(
      Math.floor(colors.length * 0.12),
      Math.max(0, colors.length - 3),
    );
    const end = Math.min(
      colors.length,
      Math.max(start + 3, Math.ceil(colors.length * 0.25)),
    );
    const sample = colors.slice(start, Math.min(end, 2000));
    inkColor = {
      r: median(sample.map((item) => item.r)),
      g: median(sample.map((item) => item.g)),
      b: median(sample.map((item) => item.b)),
    };
  } else {
    inkColor =
      luminance(background) > 0.5
        ? { r: 51, g: 65, b: 85 }
        : { r: 226, g: 232, b: 240 };
  }

  return { inkColor, inkTop, inkBottom, inkHeight };
}

type CleanBounds = { left: number; right: number; textLeft: number };
type LineInkBounds = { left: number; right: number; top: number; bottom: number };
type AdjacentInk = { capTop: number; baseline: number; fontSize: number };

function columnInk(
  context: CanvasRenderingContext2D,
  x: number,
  top: number,
  height: number,
  background: RGB,
): { blank: boolean; count: number } {
  if (height <= 0) {
    return { blank: true, count: 0 };
  }
  const data = context.getImageData(x, top, 1, height).data;
  let count = 0;
  let maxDistance = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] < 24) {
      continue;
    }
    const distance = Math.sqrt(
      (data[offset] - background.r) ** 2 +
        (data[offset + 1] - background.g) ** 2 +
        (data[offset + 2] - background.b) ** 2,
    );
    maxDistance = Math.max(maxDistance, distance);
    if (distance > INK_THRESHOLD) {
      count += 1;
    }
  }
  return { blank: maxDistance <= BACKGROUND_COLUMN_THRESHOLD, count };
}

function snapCleanBounds(
  context: CanvasRenderingContext2D,
  rect: Rect,
  line: Rect,
  background: RGB,
  imageHeight: number,
): CleanBounds {
  const imageWidth = context.canvas.width;
  const top = Math.max(0, Math.min(Math.round(line.y), imageHeight - 1));
  const height = Math.max(
    1,
    Math.min(Math.round(line.h), imageHeight - top),
  );
  const blankAt = (x: number): boolean =>
    x >= 0 &&
    x < imageWidth &&
    columnInk(context, x, top, height, background).blank;

  const leftBoundary = Math.round(rect.x);
  const leftMin = Math.max(0, leftBoundary - 16);
  const leftMax = Math.min(imageWidth - 1, leftBoundary + 6);
  let left = rect.x;
  let textLeft = rect.x;
  if (blankAt(leftBoundary)) {
    let start = leftBoundary;
    let end = leftBoundary + 1;
    while (start > leftMin && blankAt(start - 1)) {
      start -= 1;
    }
    while (end < leftMax && blankAt(end)) {
      end += 1;
    }
    left = (start + end) / 2;
    // For an inline value, start at the left edge of the gap (the prefix's
    // right edge), not at the gap's midpoint. This removes the visual space
    // between `http://` or `API_KEY=` and the replacement.
    textLeft = start;
  } else if (leftBoundary - 1 >= leftMin && blankAt(leftBoundary - 1)) {
    let start = leftBoundary - 1;
    while (start > leftMin && blankAt(start - 1)) {
      start -= 1;
    }
    left = (start + leftBoundary) / 2;
    textLeft = start;
  }

  const rightBoundary = Math.round(rect.x + rect.w);
  const rightMin = Math.max(0, rightBoundary - 6);
  const rightMax = Math.min(imageWidth, rightBoundary + 4);
  const lastColumn = rightBoundary - 1;
  let right = rect.x + rect.w;
  if (blankAt(lastColumn)) {
    let start = lastColumn;
    let end = lastColumn + 1;
    while (start > rightMin && blankAt(start - 1)) {
      start -= 1;
    }
    while (end < rightMax && blankAt(end)) {
      end += 1;
    }
    right = (start + end) / 2;
  } else if (lastColumn + 1 < rightMax && blankAt(lastColumn + 1)) {
    let end = lastColumn + 2;
    while (end < rightMax && blankAt(end)) {
      end += 1;
    }
    right = (lastColumn + 1 + end) / 2;
  }

  if (!(right > left + 1)) {
    return { left: rect.x, right: rect.x + rect.w, textLeft: rect.x };
  }
  return { left, right, textLeft };
}

function findLineTextInk(
  context: CanvasRenderingContext2D,
  line: Rect,
  background: RGB,
  imageWidth: number,
  imageHeight: number,
): LineInkBounds | null {
  const region = clampBoxToImage(line, imageWidth, imageHeight);
  if (region.w < 1 || region.h < 1) {
    return null;
  }
  const data = context.getImageData(
    region.x,
    region.y,
    region.w,
    region.h,
  ).data;
  const columns = new Uint32Array(region.w);
  for (let y = 0; y < region.h; y += 1) {
    let offset = y * region.w * 4;
    for (let x = 0; x < region.w; x += 1) {
      if (data[offset + 3] >= 24) {
        const distance = Math.sqrt(
          (data[offset] - background.r) ** 2 +
            (data[offset + 1] - background.g) ** 2 +
            (data[offset + 2] - background.b) ** 2,
        );
        if (distance > INK_THRESHOLD) {
          columns[x] += 1;
        }
      }
      offset += 4;
    }
  }

  const minimum = Math.max(2, Math.floor(region.h * 0.08));
  let left = -1;
  let right = -1;
  for (let x = 0; x < region.w; x += 1) {
    const count = columns[x];
    // A text glyph can have a tall vertical stroke, but a form/input border
    // runs through almost the entire line. Ignore those edge columns so the
    // reflow tail stops at the last character, never at the input frame.
    const edgeBorder =
      (x < 2 || x > region.w - 3) && count >= region.h * 0.45;
    const border = count >= region.h * 0.78 || edgeBorder;
    if (!border && count >= minimum) {
      if (left < 0) {
        left = x;
      }
      right = x;
    }
  }
  if (left < 0 || right < 0) {
    return null;
  }
  return {
    left: region.x + left,
    right: region.x + right + 1,
    top: region.y,
    bottom: region.y + region.h,
  };
}

function findTrailingCaretRight(
  context: CanvasRenderingContext2D,
  line: Rect,
  startX: number,
  background: RGB,
  imageWidth: number,
  imageHeight: number,
): number | null {
  const region = clampBoxToImage(line, imageWidth, imageHeight);
  if (region.w < 1 || region.h < 1) {
    return null;
  }
  const from = Math.max(0, Math.ceil(startX - region.x));
  const to = Math.min(region.w, from + 40);
  if (to <= from) {
    return null;
  }
  const data = context.getImageData(
    region.x,
    region.y,
    region.w,
    region.h,
  ).data;
  let lastDark = -1;
  for (let x = from; x < to; x += 1) {
    let dark = 0;
    for (let y = 0; y < region.h; y += 1) {
      const offset = (y * region.w + x) * 4;
      if (data[offset + 3] < 24) {
        continue;
      }
      const distance = Math.sqrt(
        (data[offset] - background.r) ** 2 +
          (data[offset + 1] - background.g) ** 2 +
          (data[offset + 2] - background.b) ** 2,
      );
      if (distance > 85) {
        dark += 1;
      }
    }
    if (dark >= Math.max(4, Math.floor(region.h * 0.3))) {
      lastDark = x;
    }
  }
  return lastDark >= 0 ? region.x + lastDark + 2 : null;
}

function sampleAdjacentInk(
  context: CanvasRenderingContext2D,
  line: Rect,
  cleanLeft: number,
  cleanRight: number,
  background: RGB,
  family: string,
  imageWidth: number,
  imageHeight: number,
): AdjacentInk | null {
  const region = clampBoxToImage(line, imageWidth, imageHeight);
  if (region.w < 1 || region.h < 1) {
    return null;
  }
  const data = context.getImageData(
    region.x,
    region.y,
    region.w,
    region.h,
  ).data;
  const rows = new Uint32Array(region.h);
  for (let y = 0; y < region.h; y += 1) {
    let offset = y * region.w * 4;
    for (let x = 0; x < region.w; x += 1) {
      const globalX = region.x + x;
      const outsideSelection =
        globalX < cleanLeft - 1 || globalX > cleanRight + 1;
      if (outsideSelection && data[offset + 3] >= 24) {
        const distance = Math.sqrt(
          (data[offset] - background.r) ** 2 +
            (data[offset + 1] - background.g) ** 2 +
            (data[offset + 2] - background.b) ** 2,
        );
        if (distance > INK_THRESHOLD) {
          rows[y] += 1;
        }
      }
      offset += 4;
    }
  }

  let peak = 0;
  for (const count of rows) {
    peak = Math.max(peak, count);
  }
  const minimum = Math.max(1, Math.floor(peak * 0.1));
  let first = -1;
  let last = -1;
  for (let y = 0; y < rows.length; y += 1) {
    if (rows[y] >= minimum) {
      if (first < 0) {
        first = y;
      }
      last = y;
    }
  }
  if (first < 0 || last < first) {
    return null;
  }
  const capTop = region.y + first;
  const baseline = region.y + last + 1;
  const capHeight = baseline - capTop;
  if (capHeight < 4) {
    return null;
  }

  context.font = `400 100px ${family}`;
  const ascent = context.measureText("H01").actualBoundingBoxAscent;
  if (!(ascent > 0)) {
    return null;
  }
  const fontSize = clamp(
    (capHeight / ascent) * 100,
    MIN_FONT_SIZE,
    MAX_FONT_SIZE,
  );
  return { capTop, baseline, fontSize };
}

function captureTail(
  context: CanvasRenderingContext2D,
  rect: Rect,
): HTMLCanvasElement | null {
  if (rect.w < 1 || rect.h < 1) {
    return null;
  }
  const tail = document.createElement("canvas");
  tail.width = Math.ceil(rect.w);
  tail.height = Math.ceil(rect.h);
  const tailContext = tail.getContext("2d");
  if (!tailContext) {
    return null;
  }
  tailContext.drawImage(
    context.canvas,
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    0,
    0,
    rect.w,
    rect.h,
  );
  return tail;
}

function paintMosaic(
  output: CanvasRenderingContext2D,
  sampling: CanvasRenderingContext2D,
  rect: Rect,
  id: string,
) {
  const data = sampling.getImageData(rect.x, rect.y, rect.w, rect.h).data;
  const block = mosaicBlockSize(rect.w, rect.h);
  const columns = Math.max(1, Math.ceil(rect.w / block));
  const rows = Math.max(1, Math.ceil(rect.h / block));
  const colors: RGB[] = [];

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x0 = column * block;
      const y0 = row * block;
      const x1 = Math.min(rect.w, x0 + block);
      const y1 = Math.min(rect.h, y0 + block);
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        let offset = (y * rect.w + x0) * 4;
        for (let x = x0; x < x1; x += 1) {
          red += data[offset];
          green += data[offset + 1];
          blue += data[offset + 2];
          count += 1;
          offset += 4;
        }
      }
      colors.push({
        r: Math.round(red / Math.max(1, count)),
        g: Math.round(green / Math.max(1, count)),
        b: Math.round(blue / Math.max(1, count)),
      });
    }
  }

  const softened = softenMosaicColors(colors, columns, rows, id);

  output.save();
  roundedRectPath(
    output,
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    Math.max(3, Math.min(4, Math.min(rect.w, rect.h) / 2)),
  );
  output.clip();

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      const factor =
        1 +
        (mulberry32(hashString(`${id}:luma:${row}:${column}`))() - 0.5) *
          0.08;
      const color = softened[index];
      output.fillStyle = rgb({
        r: clampByte(color.r * factor),
        g: clampByte(color.g * factor),
        b: clampByte(color.b * factor),
      });
      output.fillRect(
        rect.x + column * block,
        rect.y + row * block,
        block + 0.5,
        block + 0.5,
      );
    }
  }
  output.restore();
}

/**
 * Keep the mosaic orderly: soften each color toward its local neighborhood,
 * then permute only within deterministic 2x2 cells. No RGB channel jitter is
 * allowed, so white/gray text stays neutral and colored UI stays in its hue.
 */
function softenMosaicColors(
  colors: RGB[],
  columns: number,
  rows: number,
  id: string,
): RGB[] {
  const result = colors.map((color) => ({ ...color }));

  for (let row = 0; row < rows; row += 2) {
    for (let column = 0; column < columns; column += 2) {
      const indexes: number[] = [];
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const r = row + dy;
          const c = column + dx;
          if (r < rows && c < columns) {
            indexes.push(r * columns + c);
          }
        }
      }
      if (indexes.length < 2) {
        continue;
      }
      const average = {
        r: indexes.reduce((sum, index) => sum + colors[index].r, 0) / indexes.length,
        g: indexes.reduce((sum, index) => sum + colors[index].g, 0) / indexes.length,
        b: indexes.reduce((sum, index) => sum + colors[index].b, 0) / indexes.length,
      };
      const blended = indexes.map((index) => ({
        r: colors[index].r + (average.r - colors[index].r) * 0.18,
        g: colors[index].g + (average.g - colors[index].g) * 0.18,
        b: colors[index].b + (average.b - colors[index].b) * 0.18,
      }));
      const random = mulberry32(hashString(`${id}:2x2:${row}:${column}`));
      for (let index = blended.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(random() * (index + 1));
        [blended[index], blended[swap]] = [blended[swap], blended[index]];
      }
      indexes.forEach((index, position) => {
        result[index] = {
          r: Math.round(blended[position].r),
          g: Math.round(blended[position].g),
          b: Math.round(blended[position].b),
        };
      });
    }
  }
  return result;
}

function sampleBorder(
  context: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
): BorderSample {
  const ring = 2;
  const sx = Math.max(0, rect.x - ring);
  const sy = Math.max(0, rect.y - ring);
  const ex = Math.min(imageWidth, rect.x + rect.w + ring);
  const ey = Math.min(imageHeight, rect.y + rect.h + ring);
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);
  const data = context.getImageData(sx, sy, sw, sh).data;
  const colors: RGB[] = [];

  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const globalX = sx + x;
      const globalY = sy + y;
      if (
        globalX >= rect.x &&
        globalX < rect.x + rect.w &&
        globalY >= rect.y &&
        globalY < rect.y + rect.h
      ) {
        continue;
      }
      const offset = (y * sw + x) * 4;
      if (data[offset + 3] < 24) {
        continue;
      }
      colors.push({
        r: data[offset],
        g: data[offset + 1],
        b: data[offset + 2],
      });
    }
  }

  if (colors.length < 12) {
    const interior = context.getImageData(rect.x, rect.y, rect.w, rect.h).data;
    const step = Math.max(1, Math.floor(Math.sqrt((rect.w * rect.h) / 1200)));
    for (let y = 0; y < rect.h; y += step) {
      for (let x = 0; x < rect.w; x += step) {
        const offset = (y * rect.w + x) * 4;
        if (interior[offset + 3] >= 24) {
          colors.push({
            r: interior[offset],
            g: interior[offset + 1],
            b: interior[offset + 2],
          });
        }
      }
    }
  }

  if (colors.length === 0) {
    return { color: { r: 255, g: 255, b: 255 }, variance: 0 };
  }

  const color = {
    r: median(colors.map((item) => item.r)),
    g: median(colors.map((item) => item.g)),
    b: median(colors.map((item) => item.b)),
  };
  let variance = 0;
  for (const item of colors) {
    variance +=
      (item.r - color.r) ** 2 +
      (item.g - color.g) ** 2 +
      (item.b - color.b) ** 2;
  }
  variance /= colors.length * 3;
  return { color, variance };
}

function calibrateText(
  context: CanvasRenderingContext2D,
  inkHeight: number,
  family: string,
  lineText?: string,
): { fontSize: number; descent: number } {
  const probeText = lineText?.trim() ? lineText : "0H";
  const referenceSize = 100;
  context.font = `400 ${referenceSize}px ${family}`;
  let metrics = context.measureText(probeText);
  let glyphHeight =
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  if (!(glyphHeight > 0)) {
    glyphHeight = referenceSize * 0.72;
  }
  let fontSize = clamp(
    (inkHeight / glyphHeight) * referenceSize,
    MIN_FONT_SIZE,
    MAX_FONT_SIZE,
  );

  // One refinement pass at the actual size. Canvas bounding boxes are very
  // close to linear, but hinting can shift the final ascent/descent slightly.
  context.font = `400 ${fontSize}px ${family}`;
  metrics = context.measureText(probeText);
  glyphHeight =
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  if (glyphHeight > 0) {
    fontSize = clamp(
      (fontSize * inkHeight) / glyphHeight,
      MIN_FONT_SIZE,
      MAX_FONT_SIZE,
    );
  }
  context.font = `400 ${fontSize}px ${family}`;
  metrics = context.measureText(probeText);
  return {
    fontSize: Math.round(fontSize * 10) / 10,
    descent: Math.max(0, metrics.actualBoundingBoxDescent || 0),
  };
}

function maskPasswordLike(original: string): string {
  const length = Array.from(original).length;
  if (length >= 8) {
    return "12345678";
  }
  if (length >= 6) {
    return "123456";
  }
  return "1234";
}

function pickSmartText(
  context: CanvasRenderingContext2D,
  ruleType: RedactionRuleType,
  availableWidth: number,
  originalText?: string,
): string {
  if (ruleType === "manual") {
    return fitRepeated(context, "x", availableWidth);
  }
  if (ruleType === "api_key" || ruleType === "jwt") {
    return pickApiText(context, availableWidth);
  }

  const original = originalText?.trim() ?? "";
  const candidates = (SMART_TEXTS[ruleType] ?? SMART_TEXTS.path_user).filter(
    (candidate) => candidate !== original,
  );
  if (ruleType === "path_user") {
    let best: { text: string; width: number } | null = null;
    for (const candidate of candidates) {
      const width = context.measureText(candidate).width;
      if (width > availableWidth + 0.5) {
        continue;
      }
      if (!best || availableWidth - width < availableWidth - best.width) {
        best = { text: candidate, width };
      }
    }
    if (best) {
      return best.text;
    }
  } else if (ruleType === "password") {
    if (original) {
      return maskPasswordLike(original);
    }
    for (const candidate of candidates) {
      if (context.measureText(candidate).width <= availableWidth) {
        return candidate;
      }
    }
  } else {
    for (const candidate of candidates) {
      if (context.measureText(candidate).width <= availableWidth) {
        return candidate;
      }
    }
  }
  if (ruleType === "ip_port" && original) {
    const varied = original.replace(/:(\d+)$/, (_, port: string) => {
      const next = Number(port) >= 65535 ? 8080 : Number(port) + 1;
      return `:${String(next).padStart(port.length, "0")}`;
    });
    if (
      varied !== original &&
      context.measureText(varied).width <= availableWidth + 0.5
    ) {
      return varied;
    }
  }
  // Keep the calibrated font size locked. A shorter candidate is preferable to
  // shrinking the text into an illegible line.
  return candidates[candidates.length - 1] ?? original;
}

function pickApiText(
  context: CanvasRenderingContext2D,
  availableWidth: number,
): string {
  for (const prefix of ["sk-example-", "sk-"]) {
    const count = Math.min(
      64,
      Math.floor(
        (availableWidth - context.measureText(prefix).width) /
          Math.max(1, context.measureText("x").width),
      ),
    );
    if (count >= 4) {
      return `${prefix}${"x".repeat(count)}`;
    }
  }
  return fitRepeated(context, "x", availableWidth);
}

function fitRepeated(
  context: CanvasRenderingContext2D,
  glyph: string,
  availableWidth: number,
): string {
  const width = Math.max(1, context.measureText(glyph).width);
  const count = Math.max(1, Math.floor(availableWidth / width));
  return glyph.repeat(Math.min(512, count));
}

export function mosaicBlockSize(width: number, height: number): number {
  if (height <= 60) {
    return Math.max(8, Math.ceil(height / 3));
  }
  return Math.max(12, Math.min(18, Math.round(Math.min(width, height) / 6)));
}

export function roundedRectPath(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + w - r, y);
  context.quadraticCurveTo(x + w, y, x + w, y + r);
  context.lineTo(x + w, y + h - r);
  context.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  context.lineTo(x + r, y + h);
  context.quadraticCurveTo(x, y + h, x, y + h - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function clampRect(redaction: Redaction, width: number, height: number): Rect {
  const x = clamp(Math.round(redaction.x), 0, width - 1);
  const y = clamp(Math.round(redaction.y), 0, height - 1);
  const right = clamp(Math.round(redaction.x + redaction.w), x + 1, width);
  const bottom = clamp(Math.round(redaction.y + redaction.h), y + 1, height);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

function clampBoxToImage(rect: Rect, width: number, height: number): Rect {
  const x = clamp(Math.round(rect.x), 0, width - 1);
  const y = clamp(Math.round(rect.y), 0, height - 1);
  const right = clamp(Math.round(rect.x + rect.w), x + 1, width);
  const bottom = clamp(Math.round(rect.y + rect.h), y + 1, height);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

function expandClamped(
  rect: Rect,
  amount: number,
  width: number,
  height: number,
): Rect {
  const x = Math.max(0, rect.x - amount);
  const y = Math.max(0, rect.y - amount);
  const right = Math.min(width, rect.x + rect.w + amount);
  const bottom = Math.min(height, rect.y + rect.h + amount);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

function rgb(color: RGB): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

function colorDistance(a: RGB, b: RGB): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

function luminance(color: RGB): number {
  return (
    (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255
  );
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
