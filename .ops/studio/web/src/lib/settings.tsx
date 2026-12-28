import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { StudioSettings } from "@shared/types";
import { api } from "@/lib/api";
import { useTheme } from "@/lib/theme";

const STORAGE_KEY = "vault-studio-settings";

export const DEFAULT_SETTINGS: StudioSettings = {
  autoObserveOnPenIdle: true,
  penIdleDelayMs: 3000,
  penOnly: false,
  theme: "system",
};

interface SettingsContextValue {
  settings: StudioSettings;
  loaded: boolean;
  saving: boolean;
  updateSettings: (patch: Partial<StudioSettings>) => Promise<StudioSettings>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

function readCachedSettings(): StudioSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<StudioSettings>;
    return {
      autoObserveOnPenIdle:
        typeof parsed.autoObserveOnPenIdle === "boolean"
          ? parsed.autoObserveOnPenIdle
          : DEFAULT_SETTINGS.autoObserveOnPenIdle,
      penIdleDelayMs:
        typeof parsed.penIdleDelayMs === "number" && parsed.penIdleDelayMs >= 1000
          ? parsed.penIdleDelayMs
          : DEFAULT_SETTINGS.penIdleDelayMs,
      penOnly:
        typeof parsed.penOnly === "boolean" ? parsed.penOnly : DEFAULT_SETTINGS.penOnly,
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : DEFAULT_SETTINGS.theme,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function cacheSettings(next: StudioSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { setPreference } = useTheme();
  const [settings, setSettings] = useState<StudioSettings>(readCachedSettings);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .getSettings()
      .then((serverSettings) => {
        if (!active) return;
        setSettings(serverSettings);
        cacheSettings(serverSettings);
        setPreference(serverSettings.theme);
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
      const optimistic: StudioSettings = { ...settings, ...patch };
      setSettings(optimistic);
      cacheSettings(optimistic);
      if (patch.theme) {
        setPreference(patch.theme);
      }
      setSaving(true);
      try {
        const saved = await api.updateSettings(patch);
        setSettings(saved);
        cacheSettings(saved);
        if (saved.theme) {
          setPreference(saved.theme);
        }
        return saved;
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
