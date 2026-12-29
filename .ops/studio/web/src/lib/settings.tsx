import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  FontFamilyPreference,
  FontSizePreference,
  StudioSettings,
} from "@shared/types";
import { api } from "@/lib/api";
import { useTheme } from "@/lib/theme";

const STORAGE_KEY = "vault-studio-settings";
const FONT_SIZE_STORAGE_KEY = "vault-studio-font-size";
const FONT_FAMILY_STORAGE_KEY = "vault-studio-font-family";

export const DEFAULT_SETTINGS: StudioSettings = {
  autoObserveOnPenIdle: true,
  penIdleDelayMs: 3000,
  penOnly: false,
  theme: "system",
  fontSize: "md",
  fontFamily: "noto-sans",
};

interface SettingsContextValue {
  settings: StudioSettings;
  loaded: boolean;
  saving: boolean;
  updateSettings: (patch: Partial<StudioSettings>) => Promise<StudioSettings>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

function isValidFontSize(val: unknown): val is FontSizePreference {
  return val === "sm" || val === "md" || val === "lg" || val === "xl";
}

function isValidFontFamily(val: unknown): val is FontFamilyPreference {
  return val === "noto-sans" || val === "system" || val === "wenkai";
}

function normalizeClientSettings(
  raw: Partial<StudioSettings> | null | undefined,
  fallback: StudioSettings = DEFAULT_SETTINGS,
): StudioSettings {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    autoObserveOnPenIdle:
      typeof src.autoObserveOnPenIdle === "boolean"
        ? src.autoObserveOnPenIdle
        : fallback.autoObserveOnPenIdle,
    penIdleDelayMs:
      typeof src.penIdleDelayMs === "number" && src.penIdleDelayMs >= 1000
        ? src.penIdleDelayMs
        : fallback.penIdleDelayMs,
    penOnly: typeof src.penOnly === "boolean" ? src.penOnly : fallback.penOnly,
    theme:
      src.theme === "light" || src.theme === "dark" || src.theme === "system"
        ? src.theme
        : fallback.theme,
    fontSize: isValidFontSize(src.fontSize) ? src.fontSize : fallback.fontSize,
    fontFamily: isValidFontFamily(src.fontFamily) ? src.fontFamily : fallback.fontFamily,
  };
}

function applyReadingPreferences(next: StudioSettings) {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-font-size", next.fontSize);
    document.documentElement.setAttribute("data-font-family", next.fontFamily);
  }
}

function readCachedSettings(): StudioSettings {
  let mirroredFontSize: FontSizePreference = DEFAULT_SETTINGS.fontSize;
  let mirroredFontFamily: FontFamilyPreference = DEFAULT_SETTINGS.fontFamily;
  try {
    const rawSize = localStorage.getItem(FONT_SIZE_STORAGE_KEY);
    if (isValidFontSize(rawSize)) mirroredFontSize = rawSize;
    const rawFamily = localStorage.getItem(FONT_FAMILY_STORAGE_KEY);
    if (isValidFontFamily(rawFamily)) mirroredFontFamily = rawFamily;
  } catch {
    // ignore storage errors
  }

  const base: StudioSettings = {
    ...DEFAULT_SETTINGS,
    fontSize: mirroredFontSize,
    fontFamily: mirroredFontFamily,
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<StudioSettings>;
    return normalizeClientSettings(parsed, base);
  } catch {
    return base;
  }
}

function cacheSettings(next: StudioSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, next.fontSize);
    localStorage.setItem(FONT_FAMILY_STORAGE_KEY, next.fontFamily);
  } catch {
    // ignore storage errors
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { setPreference } = useTheme();
  const [settings, setSettings] = useState<StudioSettings>(readCachedSettings);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useLayoutEffect(() => {
    applyReadingPreferences(settings);
  }, [settings.fontSize, settings.fontFamily]);

  useEffect(() => {
    let active = true;
    void api
      .getSettings()
      .then((serverSettings) => {
        if (!active) return;
        const normalized = normalizeClientSettings(serverSettings, DEFAULT_SETTINGS);
        setSettings(normalized);
        applyReadingPreferences(normalized);
        cacheSettings(normalized);
        setPreference(normalized.theme);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [setPreference]);

  const updateSettings = useCallback(
    async (patch: Partial<StudioSettings>): Promise<StudioSettings> => {
      const previous = settings;
      const optimistic = normalizeClientSettings(patch, previous);
      setSettings(optimistic);
      applyReadingPreferences(optimistic);
      cacheSettings(optimistic);
      if (patch.theme) {
        setPreference(optimistic.theme);
      }
      setSaving(true);
      try {
        const saved = normalizeClientSettings(await api.updateSettings(patch), optimistic);
        setSettings(saved);
        applyReadingPreferences(saved);
        cacheSettings(saved);
        setPreference(saved.theme);
        return saved;
      } catch (err) {
        setSettings(previous);
        applyReadingPreferences(previous);
        cacheSettings(previous);
        setPreference(previous.theme);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [settings, setPreference],
  );

  const value = useMemo(
    () => ({ settings, loaded, saving, updateSettings }),
    [settings, loaded, saving, updateSettings],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useStudioSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useStudioSettings must be used within SettingsProvider");
  }
  return ctx;
}
