/**
 * Choosing a site's work profile (FB-1.3), shared by the popup and the
 * options page. A switch to a profile that protects anything less asks for
 * confirmation first: a weaker type mode, or a value or custom term the
 * new profile masks less (never-mask rules, shorter always-mask lists; the
 * service worker counts them, values never reach the page). Nothing
 * weakens silently: when the rules cannot be compared, it asks too.
 */
import { useId, useRef, useState } from 'react';
import type { WeakerRules } from '@/src/core/policy/compare.ts';
import { typeLabel } from '@/src/core/notice/text.ts';
import { NATIONAL_ID_SUBTYPES } from '@/src/shared/entities.ts';
import { createMessenger, type RuntimeLike } from '@/src/shared/messaging.ts';
import { POLICY_PROTOCOL } from '@/src/shared/policy-protocol.ts';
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

const count = (n: number, one: string, many: string): string =>
  `${n.toString()} ${n === 1 ? one : many}`;

/** What a switch protects less, in words; empty when nothing. */
export function weakerReasons(
  types: readonly PolicyTarget[],
  rules: WeakerRules | null,
): string[] {
  const reasons = types.map(targetLabel);
  if (rules === null) {
    reasons.push('your value lists could not be compared');
    return reasons;
  }
  if (rules.values > 0) {
    reasons.push(
      count(rules.values, 'value on your lists', 'values on your lists'),
    );
  }
  if (rules.terms > 0) {
    reasons.push(count(rules.terms, 'custom term', 'custom terms'));
  }
  return reasons;
}

/** Asks the service worker how a switch on `site` changes the rules. */
export function rulesComparer(
  runtime: RuntimeLike,
  site: SiteId,
): (from: string, to: string) => Promise<WeakerRules | null> {
  const messenger = createMessenger(POLICY_PROTOCOL, runtime);
  return async (from, to) => {
    const result = await messenger.send('policy.compare', { site, from, to });
    return result.ok && result.value.status === 'ok'
      ? { values: result.value.values, terms: result.value.terms }
      : null;
  };
}

/**
 * One site's profile; a switch to a profile that protects less asks first.
 * `compare` asks the service worker how the user's rules change (null when
 * it cannot answer).
 */
export function ProfileChoice({
  settings,
  site,
  apply,
  compare,
}: {
  settings: Settings;
  site: SiteId;
  apply: (change: Partial<Settings>) => void;
  compare: (from: string, to: string) => Promise<WeakerRules | null>;
}) {
  const id = useId();
  const current = activeProfile(settings, site).id;
  const [pending, setPending] = useState<{
    to: string;
    reasons: string[];
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const latest = useRef(0);
  const choose = async (to: string): Promise<void> => {
    setPending(null);
    if (to === current) return;
    const asked = ++latest.current;
    setChecking(true);
    const rules = await compare(current, to).catch(() => null);
    if (asked !== latest.current) return;
    setChecking(false);
    const reasons = weakerReasons(weakerTypes(settings, current, to), rules);
    if (reasons.length > 0) {
      setPending({ to, reasons });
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
          disabled={checking}
          onChange={(event) => {
            void choose(event.target.value);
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
            “{profileName(settings, pending.to)}” protects less on{' '}
            {SITE_NAMES[site]}: {pending.reasons.join(', ')}. Switch anyway?
          </Notice>
          <div className="mt-2 flex gap-2">
            <Button
              primary
              onClick={() => {
                commit(pending.to);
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
