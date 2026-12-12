import { appDataDir, join } from "@tauri-apps/api/path";
import {
  exists,
  mkdir,
  readTextFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { LanguagePreference } from "./i18n";
import type { RedactionMode } from "./redact";

export type AltQMode = "silent" | "editor";

export type HistoryRetention =
  | { mode: "count"; limit: number }
  | { mode: "age"; minutes: number }
  | { mode: "forever" };

export type AppSettings = {
  altQMode: AltQMode;
  silentMode: RedactionMode;
  historyRetention: HistoryRetention;
  autoStart: boolean;
  language: LanguagePreference;
};

export const DEFAULT_SETTINGS: AppSettings = {
  altQMode: "silent",
  silentMode: "smart_replace",
  historyRetention: { mode: "count", limit: 10 },
  autoStart: false,
  language: "auto",
};

const SETTINGS_FILE = "settings.json";

const LEGACY_MODE_MAP: Record<string, RedactionMode> = {
  smart_replace: "smart_replace",
  erase: "erase",
  mosaic: "mosaic",
  // M6 modes removed in M7. Keep old settings files safe and predictable.
  capsule: "smart_replace",
  pill: "smart_replace",
  solid: "smart_replace",
  blur: "smart_replace",
};

function normalizeMode(value: unknown): RedactionMode {
  return typeof value === "string"
    ? LEGACY_MODE_MAP[value] ?? "smart_replace"
    : "smart_replace";
}

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeRetention(value: unknown): HistoryRetention {
  if (!value || typeof value !== "object") {
    return DEFAULT_SETTINGS.historyRetention;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.mode === "forever") {
    return { mode: "forever" };
  }
  if (candidate.mode === "age") {
    return {
      mode: "age",
      minutes: clampInteger(candidate.minutes, 1, 365 * 24 * 60, 60),
    };
  }
  return {
    mode: "count",
    limit: clampInteger(candidate.limit, 1, 200, 10),
  };
}

export function normalizeSettings(value: unknown): AppSettings {
  if (!value || typeof value !== "object") {
    return DEFAULT_SETTINGS;
  }
  const candidate = value as Record<string, unknown>;
  return {
    altQMode: candidate.altQMode === "editor" ? "editor" : "silent",
    silentMode: normalizeMode(candidate.silentMode),
    historyRetention: normalizeRetention(candidate.historyRetention),
    autoStart: candidate.autoStart === true,
    language:
      candidate.language === "zh" || candidate.language === "en"
        ? candidate.language
        : "auto",
  };
}

export async function settingsFilePath(): Promise<string> {
  return join(await appDataDir(), SETTINGS_FILE);
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const path = await settingsFilePath();
    if (!(await exists(path))) {
      return DEFAULT_SETTINGS;
    }
    const text = await readTextFile(path);
    return normalizeSettings(JSON.parse(text));
  } catch (error) {
    console.warn("读取设置失败，使用默认设置：", error);
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const dir = await appDataDir();
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  const path = await settingsFilePath();
  await writeTextFile(path, JSON.stringify(normalizeSettings(settings), null, 2));
}
