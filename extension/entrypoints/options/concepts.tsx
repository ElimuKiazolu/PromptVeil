/**
 * Options page: the user's private topics (FB-1.4, AI concept masking).
 * A topic has a label, a short description, optional keywords and example
 * sentences, what PromptVeil does with a sentence about it (mask it with
 * the topic's stand-in, ask in Review, or stop the message) and the
 * profile it belongs to. Topics go through the service worker
 * (concept.*), which keeps them encrypted in the vault.
 */
import { useId, useState } from 'react';
import {
  conceptProblems,
  defaultConceptStandIn,
  MAX_CONCEPTS,
  tidyConcept,
  type Concept,
  type ConceptAction,
  type ConceptProblem,
  type NewConcept,
} from '@/src/core/concepts/types.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import type { Settings } from '@/src/shared/settings.ts';
import { Button, Notice } from '@/src/ui/pages/controls.tsx';
import { profileNames } from '@/src/ui/pages/profile-choice.tsx';

const messenger = createMessenger(PROTOCOL, browser.runtime);

const field =
  'rounded-md border border-graphite/30 bg-mist px-2 py-1 text-sm dark:border-mist/30 dark:bg-night';

const ACTIONS: readonly { value: ConceptAction; label: string }[] = [
  { value: 'mask', label: 'Replace the sentence with the stand-in' },
  { value: 'warn', label: 'Ask me in Review before sending' },
  { value: 'block', label: 'Stop the message' },
];

const actionName = (action: ConceptAction): string =>
  action === 'mask'
    ? 'replaced'
    : action === 'warn'
      ? 'asked in Review'
      : 'stopped';

export function problemWords(problem: ConceptProblem): string {
  switch (problem) {
    case 'label-empty':
      return 'Give the topic a name.';
    case 'label-too-long':
      return 'Use a shorter name.';
    case 'description-too-long':
      return 'Use a shorter description.';
    case 'too-many-keywords':
      return 'Use fewer keywords.';
    case 'keyword-too-long':
      return 'One of the keywords is too long.';
    case 'too-many-examples':
      return 'Use fewer example sentences.';
    case 'example-too-long':
      return 'One of the example sentences is too long.';
    case 'nothing-to-match':
      return 'Add a description, a keyword or an example sentence, so PromptVeil can recognise the topic.';
    case 'stand-in-empty':
      return 'Type the stand-in the AI sees instead.';
    case 'stand-in-too-long':
      return 'Use a shorter stand-in.';
  }
}

/** Every topic the vault holds; null when they cannot be read. */
export async function loadConcepts(): Promise<Concept[] | null> {
  const result = await messenger.send('concept.list', {});
  return result.ok && result.value.status === 'ok'
    ? result.value.concepts
    : null;
}

const splitKeywords = (text: string): string[] =>
  text.split(/[,\n]/u).map((keyword) => keyword.trim());
const splitLines = (text: string): string[] =>
  text.split('\n').map((line) => line.trim());

interface Draft {
  readonly id: string | null;
  readonly label: string;
  readonly description: string;
  readonly keywords: string;
  readonly examples: string;
  readonly action: ConceptAction;
  readonly standIn: string;
  /** True once the user typed their own stand-in. */
  readonly ownStandIn: boolean;
  readonly profile: string | null;
}

const EMPTY: Draft = {
  id: null,
  label: '',
  description: '',
  keywords: '',
  examples: '',
  action: 'mask',
  standIn: defaultConceptStandIn(''),
  ownStandIn: false,
  profile: null,
};

function draftOf(concept: Concept): Draft {
  return {
    id: concept.id,
    label: concept.label,
    description: concept.description,
    keywords: concept.keywords.join(', '),
    examples: concept.examples.join('\n'),
    action: concept.action,
    standIn: concept.standIn,
    ownStandIn: concept.standIn !== defaultConceptStandIn(concept.label),
    profile: concept.profile,
  };
}

function conceptOf(draft: Draft): NewConcept {
  return tidyConcept({
    label: draft.label,
    description: draft.description,
    keywords: splitKeywords(draft.keywords),
    examples: splitLines(draft.examples),
    action: draft.action,
    standIn: draft.standIn,
    profile: draft.profile,
  });
}

export function Concepts({
  settings,
  concepts,
  reload,
}: {
  settings: Settings;
  concepts: readonly Concept[];
  reload: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const ids = {
    label: useId(),
    description: useId(),
    keywords: useId(),
    examples: useId(),
    action: useId(),
    standIn: useId(),
    profile: useId(),
  };
  const profileOf = (id: string | null): string =>
    id === null
      ? 'Every profile'
      : (profileNames(settings).find((p) => p.id === id)?.name ?? id);
  const problems = conceptProblems(conceptOf(draft));
  const full = draft.id === null && concepts.length >= MAX_CONCEPTS;
  const save = async (): Promise<void> => {
    const concept = conceptOf(draft);
    const result = await messenger.send('concept.save', {
      concept,
      ...(draft.id === null ? {} : { id: draft.id }),
    });
    if (!result.ok || result.value.status !== 'ok') {
      setError('That topic could not be saved. Try again.');
      return;
    }
    setError(null);
    setDraft(EMPTY);
    await reload();
  };
  return (
    <div>
      <p className="text-sm">
        Describe a topic you want kept out of your messages (your health, a
        legal case, a confidential project). PromptVeil recognises sentences
        about it on this device, by its keywords and by their meaning, and
        replaces them with a stand-in, asks you first, or stops the message.
        Nothing about a topic leaves your device.
      </p>
      <ul className="mt-3 space-y-1 text-sm">
        {concepts.length === 0 ? <li>No private topics yet.</li> : null}
        {concepts.map((concept) => (
          <li
            key={concept.id}
            className="flex items-center justify-between gap-2"
          >
            <span className="break-words">
              <strong className="font-medium">{concept.label}</strong> ·{' '}
              {actionName(concept.action)} · {profileOf(concept.profile)}
              {concept.keywords.length === 0
                ? ''
                : ` · ${concept.keywords.length.toString()} keywords`}
            </span>
            <span className="flex gap-2">
              <Button
                label={`Edit ${concept.label}`}
                onClick={() => {
                  setDraft(draftOf(concept));
                  setError(null);
                }}
              >
                Edit
              </Button>
              <Button
                label={`Remove ${concept.label}`}
                onClick={() => {
                  void messenger
                    .send('concept.remove', { id: concept.id })
                    .then(async () => {
                      if (draft.id === concept.id) setDraft(EMPTY);
                      await reload();
                    });
                }}
              >
                Remove
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <h3 className="mt-4 text-sm font-medium">
        {draft.id === null ? 'Add a topic' : `Edit ${draft.label}`}
      </h3>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label htmlFor={ids.label} className="text-sm">
          Name
          <input
            id={ids.label}
            value={draft.label}
            onChange={(event) => {
              const label = event.target.value;
              setDraft({
                ...draft,
                label,
                standIn: draft.ownStandIn
                  ? draft.standIn
                  : defaultConceptStandIn(label),
              });
            }}
            className={`${field} mt-1 block w-full`}
          />
        </label>
        <label htmlFor={ids.profile} className="text-sm">
          Profile
          <select
            id={ids.profile}
            value={draft.profile ?? ''}
            onChange={(event) => {
              setDraft({
                ...draft,
                profile: event.target.value === '' ? null : event.target.value,
              });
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
      <label htmlFor={ids.description} className="mt-2 block text-sm">
        What it is about
        <textarea
          id={ids.description}
          rows={2}
          value={draft.description}
          onChange={(event) => {
            setDraft({ ...draft, description: event.target.value });
          }}
          className={`${field} mt-1 block w-full`}
        />
      </label>
      <label htmlFor={ids.keywords} className="mt-2 block text-sm">
        Keywords (optional, separated by commas; plurals and other endings are
        found too)
        <input
          id={ids.keywords}
          value={draft.keywords}
          onChange={(event) => {
            setDraft({ ...draft, keywords: event.target.value });
          }}
          className={`${field} mt-1 block w-full`}
        />
      </label>
      <label htmlFor={ids.examples} className="mt-2 block text-sm">
        Example sentences (optional, one per line)
        <textarea
          id={ids.examples}
          rows={3}
          value={draft.examples}
          onChange={(event) => {
            setDraft({ ...draft, examples: event.target.value });
          }}
          className={`${field} mt-1 block w-full`}
        />
      </label>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label htmlFor={ids.action} className="text-sm">
          When a sentence is about it
          <select
            id={ids.action}
            value={draft.action}
            onChange={(event) => {
              const action = ACTIONS.find(
                (entry) => entry.value === event.target.value,
              );
              if (action !== undefined)
                setDraft({ ...draft, action: action.value });
            }}
            className={`${field} mt-1 block w-full`}
          >
            {ACTIONS.map((action) => (
              <option key={action.value} value={action.value}>
                {action.label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={ids.standIn} className="text-sm">
          Stand-in the AI sees
          <input
            id={ids.standIn}
            value={draft.standIn}
            disabled={draft.action === 'block'}
            onChange={(event) => {
              setDraft({
                ...draft,
                standIn: event.target.value,
                ownStandIn: true,
              });
            }}
            className={`${field} mt-1 block w-full`}
          />
        </label>
      </div>
      {draft.label.trim() === '' || problems.length === 0 ? null : (
        <Notice tone="error">
          {problemWords(problems[0] ?? 'label-empty')}
        </Notice>
      )}
      {full ? (
        <Notice tone="note">
          You have {MAX_CONCEPTS.toString()} topics, the most PromptVeil keeps.
        </Notice>
      ) : null}
      {error === null ? null : <Notice tone="error">{error}</Notice>}
      <div className="mt-2 flex gap-2">
        <Button
          primary
          disabled={problems.length > 0 || full}
          onClick={() => {
            void save();
          }}
        >
          {draft.id === null ? 'Add topic' : 'Save topic'}
        </Button>
        {draft.id === null ? null : (
          <Button
            onClick={() => {
              setDraft(EMPTY);
              setError(null);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
