/**
 * The answer-quality scorer's text helpers (scripts/eval-answer.ts): the
 * tags baseline's restoration, the stand-ins read from a masked prompt,
 * and whether a stand-in still shows in a restored answer.
 */
import { carries } from '../../tests/e2e/checks/common.ts';
import type { Task, TaskValue } from './tasks.ts';

export const escape = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The value each placeholder stands for (a full name, never a first name). */
export function tagValues(task: Task): Map<string, string> {
  const out = new Map<string, string>();
  const isFirst = (value: TaskValue): boolean =>
    value.slot === 'first' || value.slot === 'first2';
  for (const value of task.values) {
    if (!isFirst(value)) out.set(value.tag, value.value);
  }
  for (const value of task.values) {
    if (!out.has(value.tag)) out.set(value.tag, value.value);
  }
  return out;
}

/** Placeholders in an answer, with or without their brackets. */
export const PLACEHOLDER =
  /\[?\b(?:PERSON|ORGANISATION|EMAIL|PHONE|ADDRESS|DATE_OF_BIRTH|CARD_NUMBER|IBAN|ID_NUMBER)_\d+\b\]?/g;

/** The tags answer with each placeholder replaced by its real value. */
export function restoreTags(task: Task, answer: string): string {
  const values = tagValues(task);
  return answer.replace(PLACEHOLDER, (match) => {
    const tag = `[${match.replace(/^\[|\]$/g, '')}]`;
    return values.get(tag) ?? match;
  });
}

/** The stand-ins of the full values, read from the masked prompt. */
export function standInsOf(
  task: Task,
  masked: string,
): Map<string, string> | null {
  // The template's text with each value as a group, in prompt order.
  let pattern = '';
  let rest = task.prompt;
  const order: TaskValue[] = [];
  for (;;) {
    let next: { at: number; value: TaskValue } | null = null;
    for (const value of task.values) {
      const at = rest.indexOf(value.value);
      if (at === -1) continue;
      if (
        next === null ||
        at < next.at ||
        (at === next.at && value.value.length > next.value.value.length)
      ) {
        next = { at, value };
      }
    }
    if (next === null) break;
    pattern += escape(rest.slice(0, next.at)) + '(.+?)';
    order.push(next.value);
    rest = rest.slice(next.at + next.value.value.length);
  }
  pattern += escape(rest);
  const match = new RegExp(`^${pattern}$`, 's').exec(masked);
  if (match === null) return null;
  const out = new Map<string, string>();
  order.forEach((value, i) => {
    const sent = match[i + 1] ?? '';
    if (value.slot === 'first' || value.slot === 'first2') return;
    if (sent !== value.value) out.set(value.value, sent);
  });
  return out;
}

/**
 * Whether a stand-in shows in the restored answer: as sent, or in a short
 * form an answer uses (a street line without town and postcode, one part
 * of a name) that the real value does not share.
 */
export function standInVisible(
  text: string,
  real: string,
  standIn: string,
): boolean {
  if (carries(text, standIn)) return true;
  const forms: string[] = [];
  const street = standIn.split(',')[0]?.trim() ?? '';
  if (standIn.includes(',') && street.length >= 6) forms.push(street);
  const realParts = new Set(real.toLowerCase().split(/\s+/));
  if (!/[\d@]/.test(standIn) && !standIn.includes(',')) {
    for (const part of standIn.split(/\s+/)) {
      if (part.length >= 3 && !realParts.has(part.toLowerCase()))
        forms.push(part);
    }
  }
  return forms.some((form) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])${escape(form)}(?![\\p{L}\\p{N}])`,
      'u',
    ).test(text),
  );
}

/**
 * The grades in a judge reply: a JSON object (optionally in a code fence)
 * with exactly one integer from 1 to 10 per label; null otherwise.
 */
export function parseGrades(
  text: string,
  labels: readonly string[],
): Record<string, number> | null {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/u, '')
    .replace(/\s*```$/u, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).sort().join() !== [...labels].sort().join()) {
    return null;
  }
  const out: Record<string, number> = {};
  for (const label of labels) {
    const grade = record[label];
    if (
      typeof grade !== 'number' ||
      !Number.isInteger(grade) ||
      grade < 1 ||
      grade > 10
    ) {
      return null;
    }
    out[label] = grade;
  }
  return out;
}
