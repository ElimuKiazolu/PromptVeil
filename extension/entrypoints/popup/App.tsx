/**
 * The toolbar popup (S5): the global switch, the current site's state with
 * its switch and pauses, the last send (types and stand-ins only), what the
 * page holds and stopped, the way to the options page and the feedback
 * form (opened in a new tab; PromptVeil sends nothing itself). Settings
 * are written only from the user's clicks, through the settings store.
 */
import { useEffect, useState } from 'react';
import markUrl from '@/assets/brand/mark.svg';
import { typeLabel } from '@/src/core/notice/text.ts';
import {
  isPopupState,
  POPUP_QUESTION,
  type PopupState,
} from '@/src/shared/popup-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import { isPaused, pauseEnds } from '@/src/shared/settings-store.ts';
import { Button, Chip, Switch } from '@/src/ui/pages/controls.tsx';
import { useSettings } from '@/src/ui/pages/use-settings.ts';
import {
  ProfileChoice,
  rulesComparer,
} from '@/src/ui/pages/profile-choice.tsx';
import {
  openFeedback,
  shippedSites,
  siteList,
  SITE_LABELS,
  SITE_ORIGINS,
} from '@/src/ui/pages/sites.ts';

/** The sites this build runs on, by origin. */
const SITES: Readonly<Record<string, { id: SiteId; name: string }>> =
  Object.fromEntries(
    shippedSites().map((id) => [
      SITE_ORIGINS[id],
      { id, name: SITE_LABELS[id] },
    ]),
  );

interface ActiveTab {
  readonly id: number;
  readonly site: { id: SiteId; name: string } | null;
}

/** The tab the popup is about (development builds: #tab=<id> for checks). */
async function activeTab(): Promise<ActiveTab | null> {
  const wanted = import.meta.env.DEV
    ? /^#tab=(\d+)$/u.exec(location.hash)?.[1]
    : undefined;
  const [tab] =
    wanted === undefined
      ? await browser.tabs.query({ active: true, lastFocusedWindow: true })
      : [await browser.tabs.get(Number(wanted))];
  if (tab?.id === undefined) return null;
  return { id: tab.id, site: SITES[originOf(tab.url ?? '')] ?? null };
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function App() {
  const { settings, change, failed } = useSettings();
  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [state, setState] = useState<PopupState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const run = { live: true };
    const isLive = (): boolean => run.live;
    void activeTab().then(async (found) => {
      if (!run.live) return;
      setTab(found);
      if (found?.site == null) return;
      try {
        const answer: unknown = await browser.tabs.sendMessage(
          found.id,
          POPUP_QUESTION,
        );
        if (isLive() && isPopupState(answer)) setState(answer);
      } catch {
        // The tab has no PromptVeil (opened before it was installed).
        if (isLive()) setState(null);
      }
    });
    return () => {
      run.live = false;
    };
  }, [settings]);

  const apply = (next: Parameters<typeof change>[0]): void => {
    change(next).then(
      () => {
        setError(null);
      },
      () => {
        setError('That setting could not be saved. Try again.');
      },
    );
  };

  const site = tab?.site ?? null;
  const paused =
    settings !== null && site !== null && isPaused(settings, site.id, now);
  const ends =
    settings !== null && site !== null
      ? pauseEnds(settings, site.id, now)
      : null;

  const status = (): string => {
    if (settings === null) return 'Loading…';
    if (site === null)
      return `PromptVeil works on ${siteList(shippedSites())}. Open one of them to see this tab's protection.`;
    if (!settings.enabled) return 'PromptVeil is off everywhere.';
    if (!settings.sites[site.id].enabled) return `Off on ${site.name}.`;
    if (paused) {
      return ends === null
        ? `Paused on ${site.name}.`
        : `Paused on ${site.name} until ${time(ends)}.`;
    }
    if (state === null) return `Reload the ${site.name} tab to protect it.`;
    if (!state.working)
      return `PromptVeil can't protect this tab. Reload the page.`;
    return `Protecting ${site.name}.`;
  };

  const pauseFor = (minutes: number): void => {
    if (site === null || settings === null) return;
    apply({
      sitePausedUntil: {
        ...settings.sitePausedUntil,
        [site.id]: Date.now() + minutes * 60_000,
      },
    });
  };

  const resume = (): void => {
    if (site === null || settings === null) return;
    const rest = { ...settings.sitePausedUntil };
    Reflect.deleteProperty(rest, site.id);
    apply({ sitePausedUntil: rest, pausedUntil: null });
  };

  return (
    <main className="w-[360px] bg-mist p-4 font-sans text-graphite dark:bg-night dark:text-mist">
      <header className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-xl font-medium">
          <img src={markUrl} alt="" width={24} height={24} />
          PromptVeil
        </h1>
      </header>
      {failed ? (
        <p
          role="alert"
          className="mt-2 text-sm text-brick dark:text-brick-light"
        >
          Settings could not be read.
        </p>
      ) : null}
      {settings === null ? null : (
        <Switch
          label="PromptVeil on"
          checked={settings.enabled}
          onChange={(enabled) => {
            apply({ enabled });
          }}
        />
      )}
      <section
        aria-labelledby="pv-site"
        className="mt-2 rounded-[10px] border border-spruce/15 p-3 dark:border-mist/20"
      >
        <h2 id="pv-site" className="text-base font-medium">
          {site?.name ?? 'This tab'}
        </h2>
        <p role="status" className="text-sm">
          {status()}
        </p>
        {settings !== null && site !== null ? (
          <>
            <Switch
              label={`Protect on ${site.name}`}
              checked={settings.sites[site.id].enabled}
              onChange={(enabled) => {
                apply({ sites: { ...settings.sites, [site.id]: { enabled } } });
              }}
            />
            <ProfileChoice
              settings={settings}
              site={site.id}
              apply={apply}
              compare={rulesComparer(browser.runtime, site.id)}
            />
            <div className="flex flex-wrap gap-2">
              {paused && settings.sites[site.id].enabled && settings.enabled ? (
                <Button onClick={resume}>Resume now</Button>
              ) : (
                <>
                  <Button
                    onClick={() => {
                      pauseFor(15);
                    }}
                  >
                    Pause 15 min
                  </Button>
                  <Button
                    onClick={() => {
                      pauseFor(60);
                    }}
                  >
                    Pause 1 hour
                  </Button>
                </>
              )}
            </div>
          </>
        ) : null}
      </section>
      {state !== null ? (
        <section aria-labelledby="pv-last" className="mt-3">
          <h2 id="pv-last" className="text-sm font-medium">
            Last message
          </h2>
          {state.lastSend === null ? (
            <p className="text-sm">Nothing sent from this tab yet.</p>
          ) : state.lastSend.length === 0 ? (
            <p className="text-sm">
              Sent as written: nothing needed a stand-in.
            </p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {state.lastSend.map((entry, index) => (
                <li
                  key={`${entry.standIn}-${index.toString()}`}
                  className="flex justify-between gap-2"
                >
                  <span>
                    {typeLabel({ type: entry.type, subtype: null, count: 1 })}
                  </span>
                  <Chip>{entry.standIn}</Chip>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-sm">
            Values protected on this page: {state.protectedValues}
          </p>
          <p className="text-sm">
            Requests stopped on this page: {state.blockedRequests}
          </p>
        </section>
      ) : null}
      {error === null ? null : (
        <p
          role="alert"
          className="mt-2 text-sm text-brick dark:text-brick-light"
        >
          {error}
        </p>
      )}
      <footer className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <span className="flex gap-2">
          <Button
            onClick={() => {
              void browser.runtime.openOptionsPage();
            }}
          >
            Settings
          </Button>
          <Button
            label="Give feedback (opens a form in a new tab)"
            onClick={openFeedback}
          >
            Give feedback
          </Button>
        </span>
        <span className="text-[13px]">Runs entirely on your device</span>
      </footer>
    </main>
  );
}
