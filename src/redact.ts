import type {
  Redaction,
  RedactionMode,
  RedactionRuleType,
} from "./utils/redactionRenderer";

export type { Redaction, RedactionMode, RedactionRuleType };
export {
  mosaicBlockSize,
  renderRedactedCanvas,
  roundedRectPath,
} from "./utils/redactionRenderer";

export type RedactionDocument = {
  version: 1;
  imageWidth: number;
  imageHeight: number;
  redactions: Redaction[];
};

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

export const REDACTION_MODES: ReadonlyArray<{
  id: RedactionMode;
  label: string;
  fullLabel: string;
  hint: string;
  key: "1" | "2" | "3";
}> = [
  {
    id: "smart_replace",
    label: "智能替换",
    fullLabel: "智能替换",
    hint: "原位示例文本替换，贴合原图字体与基线",
    key: "1",
  },
  {
    id: "erase",
    label: "无痕",
    fullLabel: "无痕抹除",
    hint: "采样周围底色覆盖，让文字自然消失",
    key: "2",
  },
  {
    id: "mosaic",
    label: "马赛克",
    fullLabel: "马赛克",
    hint: "乱序色块覆盖，稳定且不可逆",
    key: "3",
  },
];

const MODE_IDS = new Set<RedactionMode>(
  REDACTION_MODES.map((mode) => mode.id),
);

export function isRedactionMode(value: string): value is RedactionMode {
  return MODE_IDS.has(value as RedactionMode);
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("PNG 编码失败"));
      }
    }, "image/png");
  });
}

export function createPngFileName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
    now.getDate(),
  )}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `inkveil-redacted-${stamp}.png`;
}

