import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS } from "@shared/constants";
import type { AppSettings } from "@shared/types";

const SETTINGS_FILE = "settings.json";

const mergeSettings = (
  base: AppSettings,
  patch?: Partial<AppSettings> | null
): AppSettings => {
  if (!patch) {
    return base;
  }

  return {
    ...base,
    ...patch,
    thresholds: {
      ...base.thresholds,
      ...(patch.thresholds ?? {})
    }
  };
};

export class SettingsStore {
  private readonly filePath: string;
  private settings: AppSettings;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, SETTINGS_FILE);
    this.settings = this.load();
  }

  get(): AppSettings {
    return this.settings;
  }

  save(patch: Partial<AppSettings>): AppSettings {
    this.settings = mergeSettings(this.settings, patch);
    this.persist();
    return this.settings;
  }

  replace(settings: AppSettings): AppSettings {
    this.settings = mergeSettings(DEFAULT_SETTINGS, settings);
    this.persist();
    return this.settings;
  }

  private load(): AppSettings {
    try {
      if (!fs.existsSync(this.filePath)) {
        return DEFAULT_SETTINGS;
      }

      const raw = fs.readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return mergeSettings(DEFAULT_SETTINGS, parsed);
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), "utf-8");
  }
}
