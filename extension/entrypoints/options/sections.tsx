/**
 * Options page sections added in P10.2: work profiles (FB-1.3), custom terms
 * (F6), your own stand-ins (FB-3), the privacy log (U13) and the encrypted
 * settings backup. Rules go through the service worker (policy.*), the log
 * through log.*, settings through the settings store.
 */
import { useEffect, useId, useState } from 'react';
import {
  decryptBackup,
  encryptBackup,
  MIN_PASSPHRASE,
  CONTENT_FORMAT,
  BackupError,
} from '@/src/core/backup/backup.ts';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import { typeLabel } from '@/src/core/notice/text.ts';
import type { PolicyScope, ValuePolicy } from '@/src/core/policy/types.ts';
import {
  checkOwnStandIn,
  type StandInProblem,
} from '@/src/core/surrogate/own.ts';
import { logCsv, type LogAction, type LogRow } from '@/src/core/vault/log.ts';
import type { EntityType } from '@/src/shared/entities.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import type { PolicySaveRequest } from '@/src/shared/policy-protocol.ts';
import { isNewConcept } from '@/src/shared/concept-protocol.ts';
import type { Concept } from '@/src/core/concepts/types.ts';
import { PERSONAL, type Settings, type SiteId } from '@/src/shared/settings.ts';
import {
  parseSettings,
  SETTING_KEYS,
  validChange,
  writeSettings,
} from '@/src/shared/settings-store.ts';
import { Button, Chip, Notice } from '@/src/ui/pages/controls.tsx';
import {
  ProfileChoice,
  profileNames,
  rulesComparer,
} from '@/src/ui/pages/profile-choice.tsx';
import { problemText } from '@/src/ui/review/model.ts';

const messenger = createMessenger(PROTOCOL, browser.runtime);

/** The privacy log's actions as the log table names them. */
const ACTION_NAMES: Readonly<Record<LogAction, string>> = {
  masked: 'Masked',
  released: 'Sent as written',
  blocked: 'Stopped',
  restored: 'Restored',
  cancelled: 'Cancelled',
  uploaded: 'File uploaded after a warning',
};

const SITE_NAMES: Readonly<Record<SiteId, string>> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
};

/** Types a custom term or own stand-in can be given. */
const TERM_TYPES: readonly EntityType[] = [
  'CUSTOM',
  'PERSON',
  'ORG',
  'ADDRESS',
  'EMAIL',
  'PHONE',
];

const typeName = (type: EntityType): string =>
  type === 'CUSTOM'
    ? 'Custom term'
    : typeLabel({ type, subtype: null, count: 1 });

const field =
  'rounded-md border border-graphite/30 bg-mist px-2 py-1 text-sm dark:border-mist/30 dark:bg-night';

const profileName = (settings: Settings, id: string | null): string =>
  id === null
    ? 'Every profile'
    : (profileNames(settings).find((p) => p.id === id)?.name ?? id);

/** A profile id from a name: lower case, digits and hyphens. */
function idFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 30) || 'profile';
  let id = base === PERSONAL ? `${base}-2` : base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n.toString()}`;
  return id;
}

export function useRules(): {
  rules: readonly ValuePolicy[];
  reload: () => Promise<void>;
  failed: boolean;
} {
  const [rules, setRules] = useState<readonly ValuePolicy[]>([]);
  const [failed, setFailed] = useState(false);
  const reload = async (): Promise<void> => {
    const result = await messenger.send('policy.list', {});
    if (result.ok && result.value.status === 'ok') {
      setRules(result.value.policies);
      setFailed(false);
    } else {
      setFailed(true);
    }
  };
  useEffect(() => {
    const run = { live: true };
    void messenger.send('policy.list', {}).then((result) => {
      if (!run.live) return;
      if (result.ok && result.value.status === 'ok') {
        setRules(result.value.policies);
      } else {
        setFailed(true);
      }
    });
    return () => {
      run.live = false;
    };
  }, []);
  return { rules, reload, failed };
}

async function saveRule(request: PolicySaveRequest): Promise<boolean> {
  const result = await messenger.send('policy.save', request);
  return result.ok && result.value.status === 'ok';
}

async function removeRule(id: string): Promise<void> {
  await messenger.send('policy.remove', { id });
}

/** Work profiles (FB-1.3): add, rename, delete. */
export function Profiles({
  settings,
  apply,
}: {
  settings: Settings;
  apply: (change: Partial<Settings>) => void;
}) {
  const [name, setName] = useState('');
  const id = useId();
  return (
    <div>
      <p className="text-sm">
        A profile bundles its own data-type settings, custom terms and stand-ins
        (for example “Work: Acme”). Choose one per site here or in the popup.
      </p>
      <ul className="mt-3 space-y-2">
        {profileNames(settings).map((profile) => (
          <li
            key={profile.id}
            className="flex items-center justify-between gap-2 border-t border-spruce/15 pt-2 dark:border-mist/20"
          >
            <span className="text-sm font-medium">{profile.name}</span>
            {profile.id === PERSONAL ? (
              <span className="text-[13px]">Default</span>
            ) : (
              <Button
                label={`Delete ${profile.name}`}
                onClick={() => {
                  const sites = { ...settings.siteProfiles };
                  for (const site of Object.keys(sites) as SiteId[]) {
                    if (sites[site] === profile.id)
                      Reflect.deleteProperty(sites, site);
                  }
                  apply({
                    profiles: settings.profiles.filter(
                      (p) => p.id !== profile.id,
                    ),
                    siteProfiles: sites,
                  });
                }}
              >
                Delete
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <label htmlFor={id} className="sr-only">
          New profile name
        </label>
        <input
          id={id}
          value={name}
          placeholder="New profile, e.g. Work: Acme"
          onChange={(event) => {
            setName(event.target.value);
          }}
          className={`${field} min-w-0 flex-1`}
        />
        <Button
          disabled={name.trim() === '' || settings.profiles.length >= 20}
          onClick={() => {
            const newId = idFor(
              name,
              settings.profiles.map((p) => p.id),
            );
            apply({
              profiles: [
                ...settings.profiles,
                // A new profile starts as protective as Personal.
                {
                  id: newId,
                  name: name.trim(),
                  typePolicies: { ...settings.typePolicies },
                },
              ],
            });
            setName('');
          }}
        >
          Add profile
        </Button>
      </div>
      <h3 className="mt-5 text-sm font-medium">Profile per site</h3>
      {(Object.keys(SITE_NAMES) as SiteId[]).map((site) => (
        <ProfileChoice
          key={site}
          settings={settings}
          site={site}
          apply={apply}
          compare={rulesComparer(browser.runtime, site)}
        />
      ))}
    </div>
  );
}

const SCOPES: readonly { value: PolicyScope; label: string }[] = [
  { value: 'everywhere', label: 'Every site' },
  { value: 'chatgpt', label: 'ChatGPT only' },
  { value: 'claude', label: 'Claude only' },
  { value: 'gemini', label: 'Gemini only' },
];

/** Custom terms (F6): always and never terms, by type and case. */
export function Terms({
  settings,
  rules,
  reload,
}: {
  settings: Settings;
  rules: readonly ValuePolicy[];
  reload: () => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [list, setList] = useState<'always_mask' | 'never_mask'>('always_mask');
  const [type, setType] = useState<EntityType>('CUSTOM');
  const [exact, setExact] = useState(false);
  const [profile, setProfile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = {
    value: useId(),
    list: useId(),
    type: useId(),
    profile: useId(),
  };
  const terms = rules.filter(
    (rule) =>
      rule.standIn === null &&
      (rule.type === 'CUSTOM' || rule.match === 'case'),
  );
  return (
    <div>
      <p className="text-sm">
        Words PromptVeil always masks (project code names, client names,
        internal domains) or never masks (your product’s name). Matched as whole
        words.
      </p>
      <ul className="mt-3 space-y-1 text-sm">
        {terms.length === 0 ? <li>No custom terms yet.</li> : null}
        {terms.map((rule) => (
          <li key={rule.id} className="flex items-center justify-between gap-2">
            <span className="break-all">
              <strong className="font-medium">{rule.value}</strong> ·{' '}
              {rule.list === 'always_mask' ? 'always mask' : 'never mask'} ·{' '}
              {typeName(rule.type)} ·{' '}
              {rule.match === 'case' ? 'exact case' : 'any case'} ·{' '}
              {profileName(settings, rule.profile)}
            </span>
            <Button
              label={`Remove ${rule.value}`}
              onClick={() => {
                void removeRule(rule.id).then(reload);
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label htmlFor={ids.value} className="text-sm">
          Term
          <input
            id={ids.value}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
            }}
            className={`${field} mt-1 block w-full`}
          />
        </label>
        <label htmlFor={ids.list} className="text-sm">
          Rule
          <select
            id={ids.list}
            value={list}
            onChange={(event) => {
              setList(
                event.target.value === 'never_mask'
                  ? 'never_mask'
                  : 'always_mask',
              );
            }}
            className={`${field} mt-1 block w-full`}
          >
            <option value="always_mask">Always mask</option>
            <option value="never_mask">Never mask</option>
          </select>
        </label>
        <label htmlFor={ids.type} className="text-sm">
          Kind
          <select
            id={ids.type}
            value={type}
            onChange={(event) => {
              setType(
                TERM_TYPES.find((t) => t === event.target.value) ?? 'CUSTOM',
              );
            }}
            className={`${field} mt-1 block w-full`}
          >
            {TERM_TYPES.map((t) => (
              <option key={t} value={t}>
                {typeName(t)}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={ids.profile} className="text-sm">
          Profile
          <select
            id={ids.profile}
            value={profile ?? ''}
            onChange={(event) => {
              setProfile(event.target.value === '' ? null : event.target.value);
            }}
            className={`${field} mt-1 block w-full`}
          >
            <option value="">Every profile</option>
            {profileNames(settings).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={exact}
          onChange={(event) => {
            setExact(event.target.checked);
          }}
          className="accent-spruce dark:accent-mist"
        />
        Match the exact case
      </label>
      {error === null ? null : <Notice tone="error">{error}</Notice>}
      <div className="mt-2">
        <Button
          primary
          disabled={value.trim() === ''}
          onClick={() => {
            const term = value.trim();
            void saveRule({
              list,
              type,
              subtype: null,
              value: term,
              normalised: normaliseReal(type, null, null, term),
              scope: 'everywhere',
              standIn: null,
              match:
                exact || type !== 'CUSTOM' ? (exact ? 'case' : 'word') : 'word',
              profile,
            }).then(async (saved) => {
              if (!saved) {
                setError('That term could not be saved.');
                return;
              }
              setError(null);
              setValue('');
              await reload();
            });
          }}
        >
          Add term
        </Button>
      </div>
    </div>
  );
}

/** Your own stand-ins (FB-3): the same list the Review panel writes. */
export function StandIns({
  settings,
  rules,
  reload,
}: {
  settings: Settings;
  rules: readonly ValuePolicy[];
  reload: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<ValuePolicy | null>(null);
  const [value, setValue] = useState('');
  const [standIn, setStandIn] = useState('');
  const [type, setType] = useState<EntityType>('EMAIL');
  const [scope, setScope] = useState<PolicyScope>('everywhere');
  const [profile, setProfile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = {
    value: useId(),
    standIn: useId(),
    type: useId(),
    scope: useId(),
    profile: useId(),
  };
  const own = rules.filter((rule) => rule.standIn !== null);
  const trimmed = { value: value.trim(), standIn: standIn.trim() };
  const check =
    trimmed.value === '' || trimmed.standIn === ''
      ? null
      : checkOwnStandIn(
          {
            type,
            subtype: null,
            country: null,
            value: trimmed.value,
            normalised: normaliseReal(type, null, null, trimmed.value),
          },
          trimmed.standIn,
        );
  const collides =
    trimmed.standIn !== '' &&
    rules.some(
      (rule) =>
        rule.id !== editing?.id &&
        (rule.value.toLowerCase() === trimmed.standIn.toLowerCase() ||
          rule.standIn?.toLowerCase() === trimmed.standIn.toLowerCase()),
    );
  const errors: StandInProblem[] = [
    ...(check?.errors ?? []),
    ...(collides ? (['collides'] as const) : []),
  ];
  const edit = (rule: ValuePolicy): void => {
    setEditing(rule);
    setValue(rule.value);
    setStandIn(rule.standIn ?? '');
    setType(rule.type);
    setScope(rule.scope);
    setProfile(rule.profile);
  };
  return (
    <div>
      <p className="text-sm">
        Choose the stand-in the AI sees for a value, e.g. your work email →
        work@example.com. Unsafe stand-ins (a real mailbox, a dialable number, a
        real card) are refused.
      </p>
      <ul className="mt-3 space-y-1 text-sm">
        {own.length === 0 ? <li>No stand-ins of your own yet.</li> : null}
        {own.map((rule) => (
          <li
            key={rule.id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span className="break-all">
              {rule.value} → <Chip>{rule.standIn}</Chip> · {typeName(rule.type)}{' '}
              · {SCOPES.find((s) => s.value === rule.scope)?.label} ·{' '}
              {profileName(settings, rule.profile)}
            </span>
            <span className="flex gap-2">
              <Button
                label={`Edit ${rule.value}`}
                onClick={() => {
                  edit(rule);
                }}
              >
                Edit
              </Button>
              <Button
                label={`Delete ${rule.value}`}
                onClick={() => {
                  void removeRule(rule.id).then(reload);
                }}
              >
                Delete
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label htmlFor={ids.value} className="text-sm">
          Real value
          <input
            id={ids.value}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
            className={`${field} mt-1 block w-full`}
          />
        </label>
        <label htmlFor={ids.standIn} className="text-sm">
          Your stand-in
          <input
            id={ids.standIn}
            value={standIn}
            aria-describedby={`${ids.standIn}-msg`}
            onChange={(e) => {
              setStandIn(e.target.value);
            }}
            className={`${field} mt-1 block w-full`}
          />
        </label>
        <label htmlFor={ids.type} className="text-sm">
          Kind
          <select
            id={ids.type}
            value={type}
            onChange={(e) => {
              setType(TERM_TYPES.find((t) => t === e.target.value) ?? 'CUSTOM');
            }}
            className={`${field} mt-1 block w-full`}
          >
            {TERM_TYPES.map((t) => (
              <option key={t} value={t}>
                {typeName(t)}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={ids.scope} className="text-sm">
          Applies
          <select
            id={ids.scope}
            value={scope}
            onChange={(e) => {
              setScope(
                SCOPES.find((s) => s.value === e.target.value)?.value ??
                  'everywhere',
              );
            }}
            className={`${field} mt-1 block w-full`}
          >
            {SCOPES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={ids.profile} className="text-sm">
          Profile
          <select
            id={ids.profile}
            value={profile ?? ''}
            onChange={(e) => {
              setProfile(e.target.value === '' ? null : e.target.value);
            }}
            className={`${field} mt-1 block w-full`}
          >
            <option value="">Every profile</option>
            {profileNames(settings).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div id={`${ids.standIn}-msg`}>
        {errors.map((problem) => (
          <Notice key={problem} tone="error">
            Can’t use this: {problemText(problem)}
          </Notice>
        ))}
        {(check?.warnings ?? []).map((problem) => (
          <Notice key={problem} tone="warning">
            {problemText(problem)}
          </Notice>
        ))}
        {error === null ? null : <Notice tone="error">{error}</Notice>}
      </div>
      <div className="mt-2 flex gap-2">
        <Button
          primary
          disabled={check === null || errors.length > 0}
          onClick={() => {
            const previous = editing;
            void saveRule({
              list: 'always_mask',
              type,
              subtype: null,
              value: trimmed.value,
              normalised: normaliseReal(type, null, null, trimmed.value),
              scope,
              standIn: trimmed.standIn,
              match: 'word',
              profile,
            }).then(async (saved) => {
              if (!saved) {
                setError('That stand-in could not be saved.');
                return;
              }
              // An edit that moved the rule (another scope or profile).
              if (
                previous !== null &&
                (previous.scope !== scope || previous.profile !== profile)
              ) {
                await removeRule(previous.id);
              }
              setError(null);
              setEditing(null);
              setValue('');
              setStandIn('');
              await reload();
            });
          }}
        >
          {editing === null ? 'Add stand-in' : 'Save changes'}
        </Button>
        {editing === null ? null : (
          <Button
            onClick={() => {
              setEditing(null);
              setValue('');
              setStandIn('');
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

/** Downloads text as a file (from the options page itself). */
function download(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

/** The privacy log (U13): filter, show real values, export, clear. */
export function PrivacyLog() {
  const [rows, setRows] = useState<readonly LogRow[]>([]);
  const [site, setSite] = useState('');
  const [action, setAction] = useState('');
  const [revealed, setRevealed] = useState<
    Map<number, { standIn: string; real: string }[]>
  >(new Map());
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const ids = { site: useId(), action: useId() };
  useEffect(() => {
    const run = { live: true };
    void messenger
      .send('log.list', {
        ...(site === '' ? {} : { site }),
        ...(action === ''
          ? {}
          : {
              action:
                (
                  [
                    'masked',
                    'released',
                    'blocked',
                    'restored',
                    'cancelled',
                    'uploaded',
                  ] as const
                ).find((a) => a === action) ?? 'masked',
            }),
      })
      .then((result) => {
        if (!run.live) return;
        if (result.ok && result.value.status === 'ok')
          setRows(result.value.rows);
        else setError('The log could not be read.');
      });
    return () => {
      run.live = false;
    };
  }, [site, action, clearing]);
  const exportJson = (): string =>
    JSON.stringify(
      rows.map((row) => ({
        timestamp: row.timestamp,
        site: row.site,
        action: row.action,
        counts: row.counts,
        standIns: row.standIns,
        riskLevel: row.riskLevel,
        riskClues: row.riskClues,
        profile: row.profile,
      })),
      null,
      2,
    );
  return (
    <div>
      <p className="text-sm">
        What PromptVeil did, by site, type and time. The log keeps types, counts
        and stand-ins only; real values are shown only when you ask, from the
        encrypted store. Rows go with the auto-delete period.
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        <label htmlFor={ids.site} className="text-sm">
          Site{' '}
          <select
            id={ids.site}
            value={site}
            onChange={(e) => {
              setSite(e.target.value);
            }}
            className={field}
          >
            <option value="">All</option>
            {(Object.keys(SITE_NAMES) as SiteId[]).map((s) => (
              <option key={s} value={s}>
                {SITE_NAMES[s]}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={ids.action} className="text-sm">
          What{' '}
          <select
            id={ids.action}
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
            }}
            className={field}
          >
            <option value="">All</option>
            <option value="masked">Masked</option>
            <option value="released">Sent as written by you</option>
            <option value="blocked">Stopped</option>
            <option value="restored">Restored</option>
            <option value="cancelled">Cancelled</option>
            <option value="uploaded">File uploaded after a warning</option>
          </select>
        </label>
        <Button
          onClick={() => {
            download('promptveil-log.json', 'application/json', exportJson());
          }}
        >
          Export JSON
        </Button>
        <Button
          onClick={() => {
            download('promptveil-log.csv', 'text/csv', logCsv(rows));
          }}
        >
          Export CSV
        </Button>
        <Button
          danger
          onClick={() => {
            void messenger.send('log.clear', {}).then(() => {
              setRevealed(new Map());
              setClearing((x) => !x);
            });
          }}
        >
          Clear log
        </Button>
      </div>
      {error === null ? null : <Notice tone="error">{error}</Notice>}
      <table className="mt-3 w-full text-left text-sm">
        <caption className="sr-only">Privacy log</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Site</th>
            <th scope="col">What</th>
            <th scope="col">Types</th>
            <th scope="col">Stand-ins</th>
            <th scope="col">Risk</th>
            <th scope="col">
              <span className="sr-only">Real values</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={7}>Nothing logged.</td>
            </tr>
          ) : null}
          {rows.map((row) => (
            <tr
              key={row.id}
              className="border-t border-spruce/15 align-top dark:border-mist/20"
              data-log-row=""
            >
              <td>{new Date(row.timestamp).toLocaleString()}</td>
              <td>{SITE_NAMES[row.site as SiteId]}</td>
              <td>{ACTION_NAMES[row.action]}</td>
              <td>
                {Object.entries(row.counts)
                  .map(
                    ([type, n]) =>
                      `${String(n)} ${typeName(type as EntityType)}`,
                  )
                  .join(', ')}
              </td>
              <td className="break-all">
                {row.standIns.join(', ')}
                {revealed.get(row.id)?.map((pair) => (
                  <div key={pair.standIn}>
                    {pair.standIn} →{' '}
                    <strong className="font-medium">{pair.real}</strong>
                  </div>
                ))}
              </td>
              <td>{row.riskLevel ?? ''}</td>
              <td>
                {row.standIns.length === 0 ||
                row.conversationId === null ? null : (
                  <Button
                    label="Show real values"
                    onClick={() => {
                      void messenger
                        .send('log.reveal', { id: row.id })
                        .then((result) => {
                          if (result.ok && result.value.status === 'ok') {
                            const values = result.value.values;
                            setRevealed((map) =>
                              new Map(map).set(row.id, values),
                            );
                          } else {
                            setError('The real values could not be read.');
                          }
                        });
                    }}
                  >
                    Show
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Settings backup: export and import, encrypted with a passphrase. */
export function Backup({
  rules,
  concepts,
  reload,
}: {
  rules: readonly ValuePolicy[];
  concepts: readonly Concept[];
  reload: () => Promise<void>;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [message, setMessage] = useState<{
    tone: 'note' | 'error';
    text: string;
  } | null>(null);
  const ids = { pass: useId(), file: useId() };
  const exportFile = async (): Promise<void> => {
    const stored = await browser.storage.local.get([...SETTING_KEYS]);
    const text = await encryptBackup(
      crypto,
      {
        format: CONTENT_FORMAT,
        createdAt: Date.now(),
        settings: stored,
        rules: rules.map((rule) => ({
          list: rule.list,
          type: rule.type,
          subtype: rule.subtype,
          value: rule.value,
          normalised: rule.normalised,
          scope: rule.scope,
          standIn: rule.standIn,
          match: rule.match,
          profile: rule.profile,
        })),
        concepts: concepts.map((concept) => ({
          label: concept.label,
          description: concept.description,
          keywords: [...concept.keywords],
          examples: [...concept.examples],
          action: concept.action,
          standIn: concept.standIn,
          profile: concept.profile,
        })),
      },
      passphrase,
    );
    download('promptveil-settings.pvbackup', 'application/json', text);
    setMessage({
      tone: 'note',
      text: 'Backup saved. Keep the passphrase: without it the file cannot be read.',
    });
  };
  const importFile = async (file: File): Promise<void> => {
    const content = await decryptBackup(crypto, await file.text(), passphrase);
    // Every field is validated again; nothing invalid is stored.
    const settings = parseSettings(content.settings);
    await writeSettings(browser.storage.local, validChange(settings));
    let failed = 0;
    for (const rule of content.rules) {
      const result = await messenger.send(
        'policy.save',
        rule as unknown as PolicySaveRequest,
      );
      if (!result.ok || result.value.status !== 'ok') failed += 1;
    }
    for (const concept of content.concepts ?? []) {
      if (!isNewConcept(concept)) {
        failed += 1;
        continue;
      }
      // A topic of the same name and profile is replaced, not doubled.
      const same = concepts.find(
        (known) =>
          known.profile === concept.profile &&
          known.label.toLowerCase() === concept.label.trim().toLowerCase(),
      );
      const result = await messenger.send('concept.save', {
        concept,
        ...(same === undefined ? {} : { id: same.id }),
      });
      if (!result.ok || result.value.status !== 'ok') failed += 1;
    }
    await reload();
    setMessage({
      tone: failed === 0 ? 'note' : 'error',
      text:
        failed === 0
          ? 'Settings and lists restored.'
          : `Settings restored; ${String(failed)} list entries could not be read.`,
    });
  };
  const problem = (error: unknown): string => {
    if (error instanceof BackupError) {
      switch (error.problem) {
        case 'short-passphrase':
          return `Use a passphrase of at least ${String(MIN_PASSPHRASE)} characters.`;
        case 'wrong-passphrase':
          return 'Wrong passphrase, or the file was changed.';
        case 'not-a-backup':
          return 'That is not a PromptVeil backup.';
        default:
          return 'The backup could not be read.';
      }
    }
    return 'That did not work. Try again.';
  };
  return (
    <div>
      <p className="text-sm">
        Saves your settings, profiles, lists, custom terms, stand-ins and
        private topics in a file encrypted with a passphrase you choose (it
        holds real values).
      </p>
      <label htmlFor={ids.pass} className="mt-2 block text-sm">
        Passphrase
        <input
          id={ids.pass}
          type="password"
          autoComplete="new-password"
          value={passphrase}
          onChange={(e) => {
            setPassphrase(e.target.value);
          }}
          className={`${field} mt-1 block w-full`}
        />
      </label>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          disabled={passphrase.length < MIN_PASSPHRASE}
          onClick={() => {
            exportFile().catch((error: unknown) => {
              setMessage({ tone: 'error', text: problem(error) });
            });
          }}
        >
          Export backup
        </Button>
        <label htmlFor={ids.file} className="text-sm">
          Import backup{' '}
          <input
            id={ids.file}
            type="file"
            accept=".pvbackup,application/json"
            disabled={passphrase.length < MIN_PASSPHRASE}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // The same file can be chosen again (after a wrong passphrase).
              e.target.value = '';
              if (file === undefined) return;
              importFile(file).catch((error: unknown) => {
                setMessage({ tone: 'error', text: problem(error) });
              });
            }}
            className="text-sm"
          />
        </label>
      </div>
      {message === null ? null : (
        <Notice tone={message.tone}>{message.text}</Notice>
      )}
    </div>
  );
}
