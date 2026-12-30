/**
 * The options page (S6): General, Data types (FB-1 per-type policies with
 * their value lists), Your regions, Sites, Privacy & data. Every change is
 * a user action written through the settings store (validated), or through
 * the service worker for rules and delete-all. Open tabs follow at once.
 */
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import markUrl from '@/assets/brand/mark.svg';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import { typeLabel } from '@/src/core/notice/text.ts';
import type { ValuePolicy } from '@/src/core/policy/types.ts';
import { COUNTRY_CODES, type CountryCode } from '@/src/shared/country.ts';
import type { EntitySubtype, EntityType } from '@/src/shared/entities.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import { MAX_LOG_ROWS } from '@/src/core/vault/log.ts';
import {
  DEFAULT_SETTINGS,
  PERSONAL,
  type Mode,
  type PolicyTarget,
  type Settings,
  type SiteId,
  type TypePolicyMode,
} from '@/src/shared/settings.ts';
import { POLICY_TARGETS } from '@/src/shared/settings-store.ts';
import { Button, Notice, Switch } from '@/src/ui/pages/controls.tsx';
import { useSettings } from '@/src/ui/pages/use-settings.ts';
import { profileNames } from '@/src/ui/pages/profile-choice.tsx';
import { openFeedback, shippedSites, siteList } from '@/src/ui/pages/sites.ts';
import { Backup, PrivacyLog, Profiles, StandIns, Terms } from './sections.tsx';
import { Concepts, loadConcepts } from './concepts.tsx';
import type { Concept } from '@/src/core/concepts/types.ts';

const messenger = createMessenger(PROTOCOL, browser.runtime);
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const regionName = (code: string): string => regionNames.of(code) ?? code;
const SITE_NAMES: Readonly<Record<SiteId, string>> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
};
const PACK_COUNTRIES = Object.keys(DEFAULT_SETTINGS.idPacks) as CountryCode[];

type Section =
  | 'general'
  | 'profiles'
  | 'types'
  | 'terms'
  | 'standins'
  | 'concepts'
  | 'regions'
  | 'sites'
  | 'log'
  | 'privacy';
const SECTIONS: readonly { id: Section; name: string }[] = [
  { id: 'general', name: 'General' },
  { id: 'profiles', name: 'Profiles' },
  { id: 'types', name: 'Data types' },
  { id: 'terms', name: 'Custom terms' },
  { id: 'standins', name: 'Your stand-ins' },
  { id: 'concepts', name: 'Private topics' },
  { id: 'regions', name: 'Your regions' },
  { id: 'sites', name: 'Sites' },
  { id: 'log', name: 'Privacy log' },
  { id: 'privacy', name: 'Privacy & data' },
];

/** A policy target's type, subtype and label. */
function targetParts(target: PolicyTarget): {
  type: EntityType;
  subtype: EntitySubtype | null;
  label: string;
} {
  if (target.startsWith('NATIONAL_ID:')) {
    const subtype = target.slice('NATIONAL_ID:'.length) as EntitySubtype;
    return {
      type: 'NATIONAL_ID',
      subtype,
      label: typeLabel({ type: 'NATIONAL_ID', subtype, count: 1 }),
    };
  }
  const type = target as EntityType;
  return {
    type,
    subtype: null,
    label: typeLabel({ type, subtype: null, count: 2 }),
  };
}

const MODE_LABELS: Readonly<Record<TypePolicyMode, string>> = {
  all: 'Mask all',
  only: 'Mask only these values',
  except: 'Mask all except these values',
  off: 'Off',
};

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`pv-${title}`} className="mb-6">
      <h2 id={`pv-${title}`} className="mb-2 text-xl font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const next = options.find((o) => o.value === event.target.value);
          if (next !== undefined) onChange(next.value);
        }}
        className="rounded-md border border-graphite/30 bg-mist px-2 py-1 text-sm dark:border-mist/30 dark:bg-night"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One type's policy, with the value list its mode uses. */
function TypePolicy({
  target,
  mode,
  rules,
  onMode,
  onAdd,
  onRemove,
}: {
  target: PolicyTarget;
  mode: TypePolicyMode;
  rules: readonly ValuePolicy[];
  onMode: (mode: TypePolicyMode) => void;
  onAdd: (value: string) => Promise<void>;
  onRemove: (rule: ValuePolicy) => void;
}) {
  const { type, subtype, label } = targetParts(target);
  const [draft, setDraft] = useState('');
  const inputId = useId();
  const list =
    mode === 'only' ? 'always_mask' : mode === 'except' ? 'never_mask' : null;
  const values = rules.filter(
    (rule) =>
      rule.type === type &&
      (subtype === null || rule.subtype === subtype) &&
      rule.list === list,
  );
  return (
    <fieldset className="border-t border-spruce/15 py-3 dark:border-mist/20">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {(Object.keys(MODE_LABELS) as TypePolicyMode[]).map((option) => (
          <label key={option} className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={`mode-${target}`}
              value={option}
              checked={mode === option}
              onChange={() => {
                onMode(option);
              }}
              className="accent-spruce dark:accent-mist"
            />
            {MODE_LABELS[option]}
          </label>
        ))}
      </div>
      {mode === 'off' ? (
        <Notice tone="warning">
          {label} will go to the AI as written: PromptVeil won’t replace, stop
          or warn about them anywhere.
        </Notice>
      ) : null}
      {list === null ? null : (
        <div className="mt-2">
          <ul className="space-y-1 text-sm">
            {values.length === 0 ? (
              <li className="text-graphite/80 dark:text-mist/80">
                {mode === 'only'
                  ? 'No values yet: nothing of this type is masked.'
                  : 'No exceptions yet.'}
              </li>
            ) : null}
            {values.map((rule) => (
              <li
                key={rule.id}
                className="flex items-center justify-between gap-2"
              >
                <span className="break-all">{rule.value}</span>
                <Button
                  label={`Remove ${rule.value}`}
                  onClick={() => {
                    onRemove(rule);
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <label htmlFor={inputId} className="sr-only">
              Add a value for {label}
            </label>
            <input
              id={inputId}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              placeholder="Add a value"
              className="min-w-0 flex-1 rounded-md border border-graphite/30 bg-mist px-2 py-1 text-sm dark:border-mist/30 dark:bg-night"
            />
            <Button
              disabled={draft.trim() === ''}
              onClick={() => {
                void onAdd(draft.trim()).then(() => {
                  setDraft('');
                });
              }}
            >
              Add
            </Button>
          </div>
        </div>
      )}
    </fieldset>
  );
}

export default function App() {
  const { settings, change, failed } = useSettings();
  const [section, setSection] = useState<Section>('general');
  const [rules, setRules] = useState<readonly ValuePolicy[]>([]);
  const [concepts, setConcepts] = useState<readonly Concept[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<number | null>(null);
  const [logRows, setLogRows] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleted, setDeleted] = useState(false);
  /** The profile whose data types the Data types section edits. */
  const [typesProfile, setTypesProfile] = useState<string>(PERSONAL);

  const loadRules = useCallback(async () => {
    const result = await messenger.send('policy.list', {});
    if (result.ok && result.value.status === 'ok') {
      setRules(result.value.policies);
    } else {
      setError('Your value lists could not be read.');
    }
  }, []);

  const reloadConcepts = useCallback(async () => {
    const loaded = await loadConcepts();
    if (loaded === null) setError('Your private topics could not be read.');
    else setConcepts(loaded);
  }, []);

  useEffect(() => {
    const run = { live: true };
    void loadConcepts().then((loaded) => {
      if (!run.live) return;
      if (loaded === null) setError('Your private topics could not be read.');
      else setConcepts(loaded);
    });
    void messenger.send('policy.list', {}).then((result) => {
      if (!run.live) return;
      if (result.ok && result.value.status === 'ok') {
        setRules(result.value.policies);
      } else {
        setError('Your value lists could not be read.');
      }
    });
    void navigator.storage.estimate().then((estimate) => {
      if (run.live) setUsage(estimate.usage ?? null);
    });
    return () => {
      run.live = false;
    };
  }, []);

  // The log's size, read each time Privacy & data opens.
  useEffect(() => {
    if (section !== 'privacy') return;
    const run = { live: true };
    void messenger.send('log.count', {}).then((result) => {
      if (!run.live) return;
      setLogRows(
        result.ok && result.value.status === 'ok' ? result.value.rows : null,
      );
    });
    return () => {
      run.live = false;
    };
  }, [section, deleted]);

  const apply = (next: Partial<Settings>): void => {
    change(next).then(
      () => {
        setError(null);
      },
      () => {
        setError('That setting could not be saved. Try again.');
      },
    );
  };

  if (settings === null) {
    return (
      <main className="p-6 font-sans text-graphite dark:text-mist">
        {failed ? 'Settings could not be read.' : 'Loading…'}
      </main>
    );
  }

  const editedProfile =
    settings.profiles.find((profile) => profile.id === typesProfile) ?? null;
  const editedPolicies = editedProfile?.typePolicies ?? settings.typePolicies;
  const setTypePolicy = (target: PolicyTarget, mode: TypePolicyMode): void => {
    if (editedProfile === null) {
      apply({ typePolicies: { ...settings.typePolicies, [target]: mode } });
      return;
    }
    apply({
      profiles: settings.profiles.map((profile) =>
        profile.id === editedProfile.id
          ? {
              ...profile,
              typePolicies: { ...profile.typePolicies, [target]: mode },
            }
          : profile,
      ),
    });
  };
  const addRule = async (target: PolicyTarget, value: string) => {
    const { type, subtype } = targetParts(target);
    const mode = editedPolicies[target] ?? 'all';
    const result = await messenger.send('policy.save', {
      list: mode === 'only' ? 'always_mask' : 'never_mask',
      type,
      subtype,
      value,
      normalised: normaliseReal(type, subtype, null, value),
      scope: 'everywhere',
      standIn: null,
      match: 'word',
      profile: editedProfile?.id ?? PERSONAL,
    });
    if (!result.ok || result.value.status !== 'ok') {
      setError('That value could not be saved.');
      return;
    }
    await loadRules();
  };

  const removeRule = (rule: ValuePolicy): void => {
    void messenger.send('policy.remove', { id: rule.id }).then(async () => {
      await loadRules();
    });
  };

  const sitesOf = (site: SiteId, enabled: boolean): Settings['sites'] => ({
    ...settings.sites,
    [site]: { enabled },
  });

  return (
    <div className="min-h-screen bg-mist font-sans text-graphite dark:bg-night dark:text-mist">
      <header className="flex items-center gap-2 border-b border-spruce/15 px-6 py-4 dark:border-mist/20">
        <img src={markUrl} alt="" width={28} height={28} />
        <h1 className="text-xl font-medium">PromptVeil settings</h1>
        <span className="ml-auto flex gap-2">
          <Button
            onClick={() => {
              void browser.tabs.create({
                url: browser.runtime.getURL('/onboarding.html'),
              });
            }}
          >
            Show the introduction
          </Button>
          <Button
            label="Give feedback (opens a form in a new tab)"
            onClick={openFeedback}
          >
            Give feedback
          </Button>
        </span>
      </header>
      <div className="mx-auto flex max-w-5xl gap-8 px-6 py-6">
        <nav aria-label="Settings sections" className="w-48 shrink-0">
          <ul className="space-y-1">
            {SECTIONS.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-current={section === entry.id ? 'page' : undefined}
                  onClick={() => {
                    setSection(entry.id);
                  }}
                  className={`w-full rounded-md px-3 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-spruce dark:focus-visible:outline-mist ${
                    section === entry.id
                      ? 'bg-spruce font-medium text-mist dark:bg-mist dark:text-night'
                      : ''
                  }`}
                >
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 flex-1">
          {error === null ? null : <Notice tone="error">{error}</Notice>}
          {section === 'general' ? (
            <Panel title="General">
              <Switch
                label="PromptVeil on"
                description="Off: nothing is replaced, checked or stopped on any site."
                checked={settings.enabled}
                onChange={(enabled) => {
                  apply({ enabled });
                }}
              />
              <Select<Mode>
                label="Review panel"
                value={settings.mode}
                options={[
                  {
                    value: 'auto',
                    label: 'When something may be personal data',
                  },
                  {
                    value: 'review',
                    label: 'Before every send with a stand-in',
                  },
                  { value: 'off', label: 'Never (mask without asking)' },
                ]}
                onChange={(mode) => {
                  apply({ mode });
                }}
              />
              <Switch
                label="Notices"
                description="Shows when PromptVeil stopped something. Writes are stopped either way."
                checked={settings.notices}
                onChange={(notices) => {
                  apply({ notices });
                }}
              />
              <Switch
                label="Tooltips on restored values"
                checked={settings.restoreTooltips}
                onChange={(restoreTooltips) => {
                  apply({ restoreTooltips });
                }}
              />
              <Select
                label="Load the name model"
                value={settings.startup}
                options={[
                  { value: 'on-focus', label: 'When I start typing' },
                  { value: 'on-open', label: 'As soon as a chat opens' },
                ]}
                onChange={(startup) => {
                  apply({ startup });
                }}
              />
            </Panel>
          ) : null}
          {section === 'types' ? (
            <Panel title="Data types">
              <p className="text-sm">
                For each kind of value: mask all of them, only the values you
                list, all except the values you list, or none.
              </p>
              <Select<string>
                label="Profile"
                value={typesProfile}
                options={profileNames(settings).map((p) => ({
                  value: p.id,
                  label: p.name,
                }))}
                onChange={setTypesProfile}
              />
              {POLICY_TARGETS.map((target) => (
                <TypePolicy
                  key={target}
                  target={target}
                  mode={editedPolicies[target] ?? 'all'}
                  rules={rules.filter(
                    (rule) =>
                      rule.profile === null ||
                      rule.profile === (editedProfile?.id ?? PERSONAL),
                  )}
                  onMode={(mode) => {
                    setTypePolicy(target, mode);
                  }}
                  onAdd={(value) => addRule(target, value)}
                  onRemove={removeRule}
                />
              ))}
            </Panel>
          ) : null}
          {section === 'regions' ? (
            <Panel title="Your regions">
              <Select<string>
                label="Phone numbers without a country code are read as"
                value={settings.phoneRegion ?? ''}
                options={[
                  { value: '', label: 'My home regions' },
                  ...COUNTRY_CODES.filter((code) => code !== 'XK').map(
                    (code) => ({
                      value: code,
                      label: regionName(code),
                    }),
                  ),
                ]}
                onChange={(value) => {
                  const region = COUNTRY_CODES.find((code) => code === value);
                  apply({ phoneRegion: region ?? null });
                }}
              />
              <h3 className="mt-4 text-sm font-medium">
                ID numbers by country
              </h3>
              {PACK_COUNTRIES.map((country) => (
                <Switch
                  key={country}
                  label={regionName(country)}
                  checked={settings.idPacks[country] !== false}
                  onChange={(on) => {
                    apply({ idPacks: { ...settings.idPacks, [country]: on } });
                  }}
                />
              ))}
            </Panel>
          ) : null}
          {section === 'sites' ? (
            <Panel title="Sites">
              <p className="text-sm">
                This version runs on {siteList(shippedSites())}.
              </p>
              {shippedSites().map((site) => (
                <Switch
                  key={site}
                  label={SITE_NAMES[site]}
                  checked={settings.sites[site].enabled}
                  onChange={(enabled) => {
                    apply({ sites: sitesOf(site, enabled) });
                  }}
                />
              ))}
            </Panel>
          ) : null}
          {section === 'profiles' ? (
            <Panel title="Profiles">
              <Profiles settings={settings} apply={apply} />
            </Panel>
          ) : null}
          {section === 'terms' ? (
            <Panel title="Custom terms">
              <Terms settings={settings} rules={rules} reload={loadRules} />
            </Panel>
          ) : null}
          {section === 'standins' ? (
            <Panel title="Your stand-ins">
              <StandIns settings={settings} rules={rules} reload={loadRules} />
            </Panel>
          ) : null}
          {section === 'concepts' ? (
            <Panel title="Private topics">
              <Concepts
                settings={settings}
                concepts={concepts}
                reload={reloadConcepts}
              />
            </Panel>
          ) : null}
          {section === 'log' ? (
            <Panel title="Privacy log">
              <PrivacyLog />
            </Panel>
          ) : null}
          {section === 'privacy' ? (
            <>
              <Panel title="Backup">
                <Backup
                  rules={rules}
                  concepts={concepts}
                  reload={async () => {
                    await loadRules();
                    await reloadConcepts();
                  }}
                />
              </Panel>
              <Panel title="Privacy & data">
                <Select<string>
                  label="Delete conversation data after"
                  value={settings.retentionDays.toString()}
                  options={[
                    { value: '7', label: '7 days' },
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                    { value: '365', label: '1 year' },
                    { value: '0', label: 'Never' },
                  ]}
                  onChange={(value) => {
                    apply({ retentionDays: Number(value) });
                  }}
                />
                <p className="py-2 text-sm">
                  Stored on this device:{' '}
                  {usage === null
                    ? 'unknown'
                    : `${(usage / 1_048_576).toFixed(1)} MB`}{' '}
                  (encrypted values, settings and the bundled files' cache).
                </p>
                <p className="py-2 text-sm">
                  Privacy log:{' '}
                  {logRows === null
                    ? 'unknown'
                    : `${logRows.toLocaleString('en')} ${logRows === 1 ? 'row' : 'rows'}`}{' '}
                  (at most {MAX_LOG_ROWS.toLocaleString('en')}; the oldest go
                  first. Restores are one row per chat, type and day.)
                </p>
                <div className="py-2">
                  <Button
                    danger
                    onClick={() => {
                      if (!confirmDelete) {
                        setConfirmDelete(true);
                        return;
                      }
                      void messenger
                        .send('admin.deleteAll', {})
                        .then((result) => {
                          setConfirmDelete(false);
                          if (result.ok && result.value.status === 'ok') {
                            setDeleted(true);
                            void loadRules();
                          } else {
                            setError(
                              'Not everything could be deleted. Try again.',
                            );
                          }
                        });
                    }}
                  >
                    {confirmDelete
                      ? 'Click again to delete all data'
                      : 'Delete all data'}
                  </Button>
                  {deleted ? (
                    <Notice tone="note">
                      Everything was deleted. Refresh open chat tabs: values on
                      screen stay until then.
                    </Notice>
                  ) : null}
                </div>
              </Panel>
            </>
          ) : null}
        </main>
      </div>
    </div>
  );
}
