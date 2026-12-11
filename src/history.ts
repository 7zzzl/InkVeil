import { appDataDir, join } from "@tauri-apps/api/path";
import {
  exists,
  mkdir,
  readFile,
  readTextFile,
  remove,
  writeFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { AppSettings, HistoryRetention } from "./settings";

export type HistoryEntry = {
  id: string;
  createdAt: string;
  filename: string;
  width: number;
  height: number;
  redactedCount: number;
  hash: string;
};

type HistoryIndex = {
  version: 1;
  items: HistoryEntry[];
};

const INDEX_FILE = "history.json";
const EMPTY_INDEX: HistoryIndex = { version: 1, items: [] };

function isSafeFilename(filename: string): boolean {
  return (
    /^[A-Za-z0-9._-]+\.png$/.test(filename) &&
    !filename.includes("..") &&
    !filename.includes("/") &&
    !filename.includes("\\")
  );
}

function normalizeEntry(value: unknown): HistoryEntry | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    typeof candidate.createdAt !== "string" ||
    typeof candidate.filename !== "string" ||
    !Number.isFinite(candidate.width) ||
    !Number.isFinite(candidate.height) ||
    !Number.isFinite(candidate.redactedCount) ||
    typeof candidate.hash !== "string"
  ) {
    return null;
  }
  if (!isSafeFilename(candidate.filename)) {
    return null;
  }
  const createdAt = new Date(candidate.createdAt);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }
  return {
    id: candidate.id,
    createdAt: createdAt.toISOString(),
    filename: candidate.filename,
    width: Math.max(1, Math.round(candidate.width as number)),
    height: Math.max(1, Math.round(candidate.height as number)),
    redactedCount: Math.max(0, Math.round(candidate.redactedCount as number)),
    hash: candidate.hash,
  };
}

export async function historyDirPath(): Promise<string> {
  return join(await appDataDir(), "history");
}

async function ensureHistoryDir(): Promise<string> {
  const dir = await historyDirPath();
  await mkdir(dir, { recursive: true });
  return dir;
}

async function indexPath(): Promise<string> {
  return join(await historyDirPath(), INDEX_FILE);
}

async function readIndex(): Promise<HistoryIndex> {
  try {
    const path = await indexPath();
    if (!(await exists(path))) {
      return { ...EMPTY_INDEX, items: [] };
    }
    const text = await readTextFile(path);
    const parsed = JSON.parse(text) as unknown;
    const rawItems = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).items)
        ? ((parsed as Record<string, unknown>).items as unknown[])
        : [];
    return {
      version: 1,
      items: rawItems
        .map(normalizeEntry)
        .filter((entry): entry is HistoryEntry => entry !== null),
    };
  } catch (error) {
    console.warn("读取历史索引失败：", error);
    return { ...EMPTY_INDEX, items: [] };
  }
}

async function writeIndex(entries: HistoryEntry[]): Promise<void> {
  await ensureHistoryDir();
  const index: HistoryIndex = { version: 1, items: entries };
  await writeTextFile(await indexPath(), JSON.stringify(index, null, 2));
}

function retentionCutoff(retention: HistoryRetention): number | null {
  if (retention.mode === "forever") {
    return null;
  }
  if (retention.mode === "age") {
    return Date.now() - retention.minutes * 60_000;
  }
  return null;
}

async function applyRetention(
  entries: HistoryEntry[],
  retention: HistoryRetention,
): Promise<{ survivors: HistoryEntry[]; changed: boolean }> {
  const sorted = [...entries].sort(
    (left, right) =>
      new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
  );
  let survivors = sorted;
  let changed = sorted.some((entry, index) => entry !== entries[index]);

  if (retention.mode === "count") {
    survivors = sorted.slice(0, Math.max(1, retention.limit));
  } else if (retention.mode === "age") {
    const cutoff = retentionCutoff(retention);
    survivors =
      cutoff === null
        ? sorted
        : sorted.filter((entry) => new Date(entry.createdAt).getTime() >= cutoff);
  }

  const survivorIds = new Set(survivors.map((entry) => entry.id));
  const removed = sorted.filter((entry) => !survivorIds.has(entry.id));
  if (removed.length > 0) {
    changed = true;
    const dir = await historyDirPath();
    await Promise.all(
      removed.map(async (entry) => {
        try {
          await remove(await join(dir, entry.filename));
        } catch (error) {
          console.warn("清理历史原图失败：", entry.filename, error);
        }
      }),
    );
  }
  return { survivors, changed };
}

async function hashBytes(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    return Array.from(new Uint8Array(digest))
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback for environments without Web Crypto: stable FNV-1a.
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}

function makeId(): string {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `h-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function loadHistoryEntries(
  settings: AppSettings,
): Promise<HistoryEntry[]> {
  await ensureHistoryDir();
  const index = await readIndex();
  const { survivors, changed } = await applyRetention(
    index.items,
    settings.historyRetention,
  );
  if (changed) {
    await writeIndex(survivors);
  }
  return survivors;
}

export async function recordHistory(
  originalPng: Uint8Array,
  width: number,
  height: number,
  redactedCount: number,
  settings: AppSettings,
): Promise<{ entry: HistoryEntry; added: boolean }> {
  await ensureHistoryDir();
  const hash = await hashBytes(originalPng);
  const index = await readIndex();
  const duplicate = index.items.find((entry) => entry.hash === hash);
  if (duplicate) {
    return { entry: duplicate, added: false };
  }

  const id = makeId();
  const entry: HistoryEntry = {
    id,
    createdAt: new Date().toISOString(),
    filename: `${id}.png`,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    redactedCount: Math.max(0, Math.round(redactedCount)),
    hash,
  };
  const dir = await historyDirPath();
  const filePath = await join(dir, entry.filename);

  try {
    await writeFile(filePath, originalPng);
    const { survivors } = await applyRetention(
      [entry, ...index.items],
      settings.historyRetention,
    );
    await writeIndex(survivors);
    return { entry, added: true };
  } catch (error) {
    await remove(filePath).catch(() => undefined);
    throw error;
  }
}

export async function readHistoryImage(entry: HistoryEntry): Promise<Uint8Array> {
  const dir = await historyDirPath();
  return readFile(await join(dir, entry.filename));
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  const index = await readIndex();
  const entry = index.items.find((item) => item.id === id);
  if (!entry) {
    return;
  }
  const dir = await historyDirPath();
  await remove(await join(dir, entry.filename)).catch(() => undefined);
  await writeIndex(index.items.filter((item) => item.id !== id));
}

export async function clearHistory(): Promise<void> {
  try {
    await remove(await historyDirPath(), { recursive: true });
  } catch (error) {
    // A missing directory means history is already empty.
    console.warn("清空历史目录时出现提示：", error);
  }
}
