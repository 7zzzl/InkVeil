import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import type { OcrBox, OcrLineInput } from "./utils/sensitiveRules";

const OCR_BASE = new URL(
  `${import.meta.env.BASE_URL}ocr/`,
  window.location.href,
).href;
const TARGET_MAX_EDGE = 2600;

type ProgressReporter = (message: string, percent: number | null) => void;

type TessBox = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

type TessSymbol = {
  text: string;
  bbox: TessBox;
};

type TessWord = {
  text: string;
  bbox: TessBox;
  font_name?: string;
  symbols?: TessSymbol[];
};

type TessLine = {
  text: string;
  bbox: TessBox;
  words: TessWord[];
};

type TessParagraph = {
  lines: TessLine[];
};

type TessBlock = {
  paragraphs: TessParagraph[];
};

export type OcrDocument = {
  lines: OcrLineInput[];
  width: number;
  height: number;
  text: string;
};

let workerPromise: Promise<Worker> | null = null;
let progressReporter: ProgressReporter | null = null;

function setProgress(message: string, percent: number | null) {
  progressReporter?.(message, percent);
}

function translateStatus(status: string) {
  if (status.includes("recognizing")) {
    return "正在识别文字";
  }
  if (status.includes("loading language") || status.includes("traineddata")) {
    return "正在加载本地英文语言包";
  }
  if (status.includes("initializing")) {
    return "正在初始化本地识别引擎";
  }
  if (status.includes("loading tesseract core")) {
    return "正在加载本地识别核心";
  }
  return "正在准备识别引擎";
}

async function createOcrWorker() {
  setProgress("正在加载本地识别引擎…", null);
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: new URL("worker.min.js", OCR_BASE).href,
    corePath: new URL("core", OCR_BASE).href,
    langPath: new URL("lang", OCR_BASE).href,
    workerBlobURL: false,
    gzip: true,
    cacheMethod: "none",
    logger: (message) => {
      const percent =
        message.status.includes("recognizing") &&
        typeof message.progress === "number"
          ? Math.round(message.progress * 100)
          : null;
      setProgress(translateStatus(message.status), percent);
    },
    errorHandler: (error) => {
      console.error("OCR worker error:", error);
    },
  });
  await worker.setParameters({
    preserve_interword_spaces: "1",
    tessedit_pageseg_mode: PSM.AUTO,
  });
  return worker;
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = createOcrWorker().catch((error: unknown) => {
      workerPromise = null;
      console.error("OCR 引擎初始化失败：", error);
      throw new Error("OCR 引擎初始化失败，请重试。");
    });
  }
  return workerPromise;
}

function scaleBox(box: TessBox, scale: number, width: number, height: number): OcrBox {
  const x = Math.max(0, Math.min(width - 1, Math.round(box.x0 / scale)));
  const y = Math.max(0, Math.min(height - 1, Math.round(box.y0 / scale)));
  const right = Math.max(x + 1, Math.min(width, Math.round(box.x1 / scale)));
  const bottom = Math.max(y + 1, Math.min(height, Math.round(box.y1 / scale)));
  return { x, y, w: right - x, h: bottom - y };
}

function parseBlocks(
  blocks: TessBlock[] | null,
  scale: number,
  width: number,
  height: number,
) {
  const lines: OcrLineInput[] = [];
  if (!blocks) {
    return lines;
  }
  for (const block of blocks) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const words = (line.words ?? [])
          .filter((word) => word.text?.trim())
          .map((word) => ({
            text: word.text.trim(),
            bbox: scaleBox(word.bbox, scale, width, height),
            fontName: word.font_name?.trim() || undefined,
            symbols: (word.symbols ?? [])
              .filter((symbol) => symbol.text?.trim())
              .map((symbol) => ({
                text: symbol.text.trim(),
                bbox: scaleBox(symbol.bbox, scale, width, height),
              }))
              .filter((symbol) => symbol.bbox.w > 0 && symbol.bbox.h > 0),
          }))
          .filter((word) => word.bbox.w > 0 && word.bbox.h > 0);
        if (words.length === 0) {
          continue;
        }
        lines.push({
          text: line.text?.trim() || words.map((word) => word.text).join(" "),
          bbox: scaleBox(line.bbox, scale, width, height),
          words,
        });
      }
    }
  }
  return lines;
}

export async function runOcr(
  bitmap: ImageBitmap,
  onProgress?: ProgressReporter,
): Promise<OcrDocument> {
  progressReporter = onProgress ?? null;
  const width = bitmap.width;
  const height = bitmap.height;
  const maxEdge = Math.max(width, height);
  const scale = Math.min(2, Math.max(0.5, TARGET_MAX_EDGE / Math.max(1, maxEdge)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("无法创建 OCR 画布。");
  }
  context.fillStyle = "#FFFFFF";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

  const worker = await getWorker();
  try {
    setProgress("正在识别文字…", 0);
    const result = await worker.recognize(
      canvas,
      {},
      { text: true, blocks: true },
    );
    const blocks = result.data.blocks as unknown as TessBlock[] | null;
    const lines = parseBlocks(blocks, scale, width, height);
    setProgress("识别完成", 100);
    return {
      lines,
      width,
      height,
      text: result.data.text ?? "",
    };
  } catch (error) {
    console.error("OCR 识别失败：", error);
    workerPromise = null;
    void worker.terminate().catch(() => undefined);
    throw new Error("识别失败，请重试。");
  } finally {
    progressReporter = null;
  }
}
