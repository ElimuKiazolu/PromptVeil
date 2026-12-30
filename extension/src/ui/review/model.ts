/**
 * The Review panel's state, without the DOM: each listed value's choice,
 * the user's own stand-in and its scope, their checks, what the send does
 * with each value and which rules it saves. Pure, so every rule of the
 * panel is tested on its own.
 */
import type { PolicyScope } from '@/src/core/policy/types.ts';
import {
  defaultAction,
  type ReviewAnswer,
  type ReviewChoice,
  type ReviewItem,
  type ReviewRequest,
} from '@/src/core/review/types.ts';
import type { StandInCheck } from '@/src/core/surrogate/own.ts';
import type { PolicySaveRequest } from '@/src/shared/policy-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';

/** What the user can pick for a value. */
export type Choice = 'mask' | 'release' | 'always' | 'never' | 'own';

export const CHOICES: readonly Choice[] = [
  'mask',
  'release',
  'always',
  'never',
  'own',
];

/**
 * The choices offered for a value: a sentence about a concept (FB-1.4) is
 * masked or sent as written (its rules live on the options page); a date
 * of birth takes no own stand-in.
 */
export function choicesFor(item: ReviewItem): readonly Choice[] {
  if (item.item.type === 'CONCEPT') return ['mask', 'release'];
  if (item.item.type === 'DOB') return CHOICES.filter((c) => c !== 'own');
  return CHOICES;
}

export function choiceLabel(choice: Choice, item: ReviewItem): string {
  switch (choice) {
    case 'mask':
      return item.status === 'kept' ? 'Mask this time' : 'Keep masked';
    case 'release':
      return 'Send as written (this message only)';
    case 'always':
      return 'Always mask';
    case 'never':
      return 'Never mask this value';
    case 'own':
      return 'Use my own stand-in…';
  }
}

export interface RowState {
  readonly item: ReviewItem;
  readonly choice: Choice;
  /** The user's own stand-in as typed (choice 'own'). */
  readonly own: string;
  /** Where an always/never rule or own stand-in applies. */
  readonly scope: PolicyScope;
  /** The own stand-in's check (null until something is typed). */
  readonly check: StandInCheck | null;
}

export interface ReviewModel {
  readonly request: ReviewRequest;
  readonly rows: readonly RowState[];
}

export function initialModel(request: ReviewRequest): ReviewModel {
  return {
    request,
    rows: request.items.map((item) => ({
      item,
      choice: defaultAction(item.status) === 'mask' ? 'mask' : 'release',
      own: '',
      scope: 'everywhere',
      check: null,
    })),
  };
}

export function withRow(
  model: ReviewModel,
  key: string,
  change: Partial<Omit<RowState, 'item'>>,
): ReviewModel {
  return {
    ...model,
    rows: model.rows.map((row) =>
      row.item.key === key ? { ...row, ...change } : row,
    ),
  };
}

/** True when the value goes out with a stand-in. */
export function isMasked(choice: Choice): boolean {
  return choice === 'mask' || choice === 'always' || choice === 'own';
}

/** Why Send is not possible yet (null when it is). */
export function sendBlocker(model: ReviewModel): string | null {
  for (const row of model.rows) {
    if (row.choice !== 'own') continue;
    if (row.check === null || row.own.trim() === '') {
      return 'Type your stand-in, or pick another option.';
    }
    if (row.check.errors.length > 0) {
      return 'One of your stand-ins can’t be used. Change it, or pick another option.';
    }
  }
  return null;
}

/** What the pipeline does with each value. */
export function answerOf(model: ReviewModel): ReviewAnswer {
  const choices = new Map<string, ReviewChoice>();
  for (const row of model.rows) {
    choices.set(
      row.item.key,
      row.choice === 'own'
        ? { action: 'mask', standIn: row.own.trim() }
        : { action: isMasked(row.choice) ? 'mask' : 'release' },
    );
  }
  return { choices };
}

/** The rules the send saves (always, never, own stand-ins). */
export function rulesOf(model: ReviewModel): PolicySaveRequest[] {
  const out: PolicySaveRequest[] = [];
  for (const row of model.rows) {
    const { item } = row.item;
    const base = {
      type: item.type,
      subtype: item.subtype,
      value: item.value,
      normalised: item.normalised,
      scope: row.scope,
    };
    if (row.choice === 'always') {
      out.push({ ...base, list: 'always_mask', standIn: null });
    } else if (row.choice === 'never') {
      out.push({ ...base, list: 'never_mask', standIn: null });
    } else if (row.choice === 'own') {
      out.push({ ...base, list: 'always_mask', standIn: row.own.trim() });
    }
  }
  return out;
}

/** The scopes offered: every site, or the one the tab is on. */
export function scopesFor(site: SiteId): readonly PolicyScope[] {
  return ['everywhere', site];
}

/** The prompt as the AI will get it, in pieces (stand-ins marked). */
export function previewPieces(
  model: ReviewModel,
): { readonly text: string; readonly standIn: boolean }[] {
  const { text, spans } = model.request;
  const rows = new Map(model.rows.map((row) => [row.item.key, row]));
  const pieces: { text: string; standIn: boolean }[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    const row = rows.get(span.key);
    if (row === undefined) continue;
    // Sent as written: nothing to mark; values inside it (a sentence about
    // a concept holds an email, say) still are.
    if (!isMasked(row.choice)) continue;
    if (span.start > cursor) {
      pieces.push({ text: text.slice(cursor, span.start), standIn: false });
    }
    const own = row.choice === 'own' ? row.own.trim() : '';
    pieces.push({
      text: own !== '' && !row.item.existing ? own : row.item.standIn,
      standIn: true,
    });
    cursor = span.end;
  }
  if (cursor < text.length) {
    pieces.push({ text: text.slice(cursor), standIn: false });
  }
  return pieces;
}

/**
 * The value partly hidden for the list (shown in full with the eye
 * button): the first and last two characters, an email's domain kept.
 */
export function partlyHidden(value: string): string {
  const at = value.lastIndexOf('@');
  if (at > 0) return `${partlyHidden(value.slice(0, at))}${value.slice(at)}`;
  const chars = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value),
    (part) => part.segment,
  );
  if (chars.length <= 4) return '•'.repeat(Math.max(3, chars.length));
  return `${chars.slice(0, 2).join('')}•••${chars.slice(-2).join('')}`;
}

/** Problems of an own stand-in, as the panel words them. */
export function problemText(problem: string): string {
  switch (problem) {
    case 'empty':
      return 'Type a stand-in.';
    case 'too-long':
      return 'That stand-in is too long.';
    case 'same-as-real':
      return 'That is the real value. Choose something else.';
    case 'email-deliverable':
      return 'Use an address that can’t receive mail, e.g. at example.com, example.org or a .test domain.';
    case 'phone-dialable':
      return 'That number could reach someone. Use a fictional number, e.g. from the TV and film range.';
    case 'card-not-test':
      return 'Use a published test card number, so no payment can go through.';
    case 'invalid-format':
      return 'That isn’t a valid number of this kind (format or check digit).';
    case 'unsupported':
      return 'Dates of birth always get a shifted stand-in date.';
    case 'collides':
      return 'That is already a real value or a stand-in in use. Choose something else.';
    case 'looks-issued':
      return 'This could be a real person’s number. Prefer one from a test range.';
    case 'may-reach-account':
      return 'A bank account with this number may exist. Use it only as text.';
    default:
      return 'That stand-in can’t be used.';
  }
}
