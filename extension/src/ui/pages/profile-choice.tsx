/**
 * Choosing a site's work profile (FB-1.3), shared by the popup and the
 * options page. A switch to a profile that protects some type less asks
 * for confirmation first; nothing weakens silently.
 */
import { useId, useState } from 'react';
import { typeLabel } from '@/src/core/notice/text.ts';
import { NATIONAL_ID_SUBTYPES } from '@/src/shared/entities.ts';
import {
  PERSONAL,
  type PolicyTarget,
  type Settings,
  type SiteId,
} from '@/src/shared/settings.ts';
import { activeProfile, weakerTypes } from '@/src/shared/settings-store.ts';
import { Button, Notice } from './controls.tsx';

const SITE_NAMES: Readonly<Record<SiteId, string>> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
};

const field =
  'rounded-md border border-graphite/30 bg-mist px-2 py-1 text-sm dark:border-mist/30 dark:bg-night';

export function profileNames(
  settings: Settings,
): { id: string; name: string }[] {
  return [
    { id: PERSONAL, name: 'Personal' },
    ...settings.profiles.map(({ id, name }) => ({ id, name })),
  ];
}

const profileName = (settings: Settings, id: string): string =>
  profileNames(settings).find((p) => p.id === id)?.name ?? id;

function targetLabel(target: PolicyTarget): string {
  if (target.startsWith('NATIONAL_ID:')) {
    const subtype =
      NATIONAL_ID_SUBTYPES.find((st) => `NATIONAL_ID:${st}` === target) ?? null;
    return typeLabel({ type: 'NATIONAL_ID', subtype, count: 2 });
  }
  return typeLabel({
    type: target as Exclude<PolicyTarget, `NATIONAL_ID:${string}`>,
    subtype: null,
    count: 2,
  });
}

/**
 * One site's profile; a switch to a profile that protects less asks first.
 */
export function ProfileChoice({
  settings,
  site,
  apply,
}: {
  settings: Settings;
  site: SiteId;
  apply: (change: Partial<Settings>) => void;
}) {
  const id = useId();
  const current = activeProfile(settings, site).id;
  const [pending, setPending] = useState<string | null>(null);
  const check = (from: string, to: string): string[] =>
    weakerTypes(settings, from, to).map(targetLabel);
  const choose = (to: string): void => {
    if (to === current) return;
    if (check(current, to).length > 0) {
      setPending(to);
      return;
    }
    commit(to);
  };
  const commit = (to: string): void => {
    const sites = { ...settings.siteProfiles };
    if (to === PERSONAL) Reflect.deleteProperty(sites, site);
    else sites[site] = to;
    apply({ siteProfiles: sites });
    setPending(null);
  };
  return (
    <div className="py-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium">
          Profile on {SITE_NAMES[site]}
        </label>
        <select
          id={id}
          value={current}
          onChange={(event) => {
            choose(event.target.value);
          }}
          className={field}
        >
          {profileNames(settings).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {pending === null ? null : (
        <div className="mt-2">
          <Notice tone="warning">
            “{profileName(settings, pending)}” protects less on{' '}
            {SITE_NAMES[site]}: {check(current, pending).join(', ')}. Switch
            anyway?
          </Notice>
          <div className="mt-2 flex gap-2">
            <Button
              primary
              onClick={() => {
                commit(pending);
              }}
            >
              Switch anyway
            </Button>
            <Button
              onClick={() => {
                setPending(null);
              }}
            >
              Keep {profileName(settings, current)}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
