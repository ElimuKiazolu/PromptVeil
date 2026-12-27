/**
 * The settings as the popup and options page show and change them: read
 * through the settings store (the same reading every context uses), kept
 * current when another page or tab changes them, written only from a
 * user's action through the store's validation.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Settings } from '@/src/shared/settings.ts';
import {
  parseSettings,
  SETTING_KEYS,
  writeSettings,
} from '@/src/shared/settings-store.ts';

export interface SettingsHandle {
  readonly settings: Settings | null;
  /** Stores a change (after a user action); rejects when it cannot. */
  readonly change: (change: Partial<Settings>) => Promise<void>;
  readonly failed: boolean;
}

export function useSettings(): SettingsHandle {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const read = (): void => {
      browser.storage.local.get([...SETTING_KEYS]).then(
        (stored) => {
          if (live) setSettings(parseSettings(stored));
        },
        () => {
          if (live) setFailed(true);
        },
      );
    };
    read();
    const onChanged = (_changes: unknown, area: string): void => {
      if (area === 'local') read();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const change = useCallback(async (next: Partial<Settings>) => {
    await writeSettings(browser.storage.local, next);
  }, []);

  return { settings, change, failed };
}
