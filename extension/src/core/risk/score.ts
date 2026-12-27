/**
 * The re-identification risk meter (TR-K1–K3, F19–F20), computed on the
 * device from the text as it will be sent. Values PromptVeil replaces with
 * stand-ins carry no risk; what counts is what the AI would still read:
 *
 * 1. Quasi-identifier categories (TR-K1) found in the text left as written,
 *    each counted once with its weight: exact age or date of birth 3,
 *    town or city 2, institution or employer 2, job title 1, specific date
 *    1, gender 1, rare condition or distinctive role 2, family relation 1.
 *    Found by patterns and word lists (TR-K3), English only.
 * 2. Direct identifiers the user lets go as written (sent as written, a
 *    type switched off, a kept public name) count too: national ID, card
 *    or bank number 4, email, phone, address, date of birth 3, name or
 *    organisation 2, anything else 1.
 * 3. Combination: three or more different kinds of direct identifier as
 *    written add 2 (name + ID + address together identify a person far more
 *    than each alone).
 *
 * Levels (TR-K2): Low below 3, Medium 3–5, High 6 or more. The weights are
 * the TR-K1 starting values; the evaluation tunes them against human
 * labels. Only category names and the score leave this module, never text.
 */
import type { EntityType } from '../../shared/entities.ts';

export type RiskLevel = 'low' | 'medium' | 'high';

/** TR-K1 categories (names only are ever stored or shown). */
export type RiskClue =
  | 'AGE'
  | 'TOWN'
  | 'EMPLOYER'
  | 'JOB'
  | 'DATE'
  | 'GENDER'
  | 'CONDITION'
  | 'FAMILY'
  | 'DIRECT'
  | 'COMBINATION';

export const CLUE_WEIGHTS: Readonly<
  Record<Exclude<RiskClue, 'DIRECT'>, number>
> = {
  AGE: 3,
  TOWN: 2,
  EMPLOYER: 2,
  JOB: 1,
  DATE: 1,
  GENDER: 1,
  CONDITION: 2,
  FAMILY: 1,
  COMBINATION: 2,
};

/** Weight of a direct identifier sent as written. */
export function directWeight(type: EntityType): number {
  switch (type) {
    case 'NATIONAL_ID':
    case 'CARD':
    case 'BANK':
    case 'PASSPORT':
      return 4;
    case 'EMAIL':
    case 'PHONE':
    case 'ADDRESS':
    case 'DOB':
      return 3;
    case 'PERSON':
    case 'ORG':
      return 2;
    default:
      return 1;
  }
}

const JOBS = [
  'engineer',
  'nurse',
  'teacher',
  'manager',
  'developer',
  'doctor',
  'lawyer',
  'accountant',
  'intern',
  'analyst',
  'student',
  'professor',
  'lecturer',
  'pharmacist',
  'surgeon',
  'paramedic',
  'designer',
  'consultant',
  'director',
  'officer',
  'clerk',
  'cashier',
  'chef',
  'driver',
  'electrician',
  'plumber',
  'architect',
  'researcher',
  'scientist',
  'technician',
  'receptionist',
  'solicitor',
  'barrister',
  'midwife',
  'dentist',
  'therapist',
  'pilot',
];
const GENDERS = [
  'woman',
  'man',
  'male',
  'female',
  'girl',
  'boy',
  'non-binary',
  'nonbinary',
  'transgender',
  'trans woman',
  'trans man',
];
const FAMILY = [
  'mother',
  'father',
  'mum',
  'mom',
  'dad',
  'wife',
  'husband',
  'son',
  'daughter',
  'brother',
  'sister',
  'grandmother',
  'grandfather',
  'aunt',
  'uncle',
  'niece',
  'nephew',
  'cousin',
  'partner',
  'fiancé',
  'fiancee',
];
const CONDITIONS = [
  'diabetes',
  'cancer',
  'hiv',
  'aids',
  'pregnant',
  'pregnancy',
  'autism',
  'autistic',
  'adhd',
  'depression',
  'epilepsy',
  'disability',
  'disabled',
  'wheelchair',
  'dementia',
  'schizophrenia',
  'bipolar',
  'multiple sclerosis',
  'cystic fibrosis',
  'dialysis',
  'chemotherapy',
  'transplant',
  'rare disease',
  'mayor',
  'ceo',
  'head teacher',
  'headteacher',
  'principal',
  'chairman',
  'chairwoman',
  'only female',
  'only male',
  'olympian',
];

const words = (list: readonly string[]): RegExp =>
  new RegExp(
    `\\b(?:${list.map((w) => w.replace(/[-]/g, '[- ]?')).join('|')})s?\\b`,
    'iu',
  );

const PATTERNS: readonly (readonly [
  Exclude<RiskClue, 'DIRECT' | 'COMBINATION'>,
  RegExp,
])[] = [
  [
    'AGE',
    /\b\d{1,3}[- ]?(?:years?|yrs?)[- ]?old\b|\baged? \d{1,3}\b|\b(?:born in|born on) \d{4}\b/iu,
  ],
  [
    'TOWN',
    /\b(?:live|lives|living|lived|based|from|born|grew up|moved to|moving to|resident) (?:in|to|at)? ?[A-Z][\p{Ll}]+/u,
  ],
  [
    'EMPLOYER',
    /\b(?:work|works|working|worked|intern|interns|interning|employed|study|studies|studying|student) (?:at|for|with) [A-Z]|\b(?:university|college|school|hospital|academy|institute)\b/iu,
  ],
  ['JOB', words(JOBS)],
  [
    'DATE',
    /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)?\b/iu,
  ],
  ['GENDER', words(GENDERS)],
  ['CONDITION', words(CONDITIONS)],
  ['FAMILY', words(FAMILY)],
];

export interface RiskResult {
  readonly level: RiskLevel;
  readonly score: number;
  /** Categories found, each once (names only). */
  readonly clues: readonly RiskClue[];
}

export function levelOf(score: number): RiskLevel {
  return score >= 6 ? 'high' : score >= 3 ? 'medium' : 'low';
}

/**
 * The risk of sending `text` with the spans in `masked` replaced by
 * stand-ins (they are left out: a stand-in is not the person's data), and
 * the direct identifiers that go as written.
 */
export function scoreRisk(
  text: string,
  masked: readonly { start: number; end: number }[],
  asWritten: readonly { type: EntityType }[],
): RiskResult {
  let rest = '';
  let cursor = 0;
  for (const span of [...masked].sort((a, b) => a.start - b.start)) {
    if (span.start < cursor) continue;
    rest += `${text.slice(cursor, span.start)} `;
    cursor = span.end;
  }
  rest += text.slice(cursor);
  const clues: RiskClue[] = [];
  let score = 0;
  for (const [clue, pattern] of PATTERNS) {
    if (pattern.test(rest)) {
      clues.push(clue);
      score += CLUE_WEIGHTS[clue];
    }
  }
  const kinds = new Set<EntityType>();
  for (const item of asWritten) {
    if (kinds.has(item.type)) continue;
    kinds.add(item.type);
    score += directWeight(item.type);
  }
  if (kinds.size > 0) clues.push('DIRECT');
  if (kinds.size >= 3) {
    clues.push('COMBINATION');
    score += CLUE_WEIGHTS.COMBINATION;
  }
  return { level: levelOf(score), score, clues };
}
