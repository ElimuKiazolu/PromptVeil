/**
 * The send pipeline: replaces each confirmed detection in a prompt with its
 * stand-in (TR §3, outbound: rules, then the NER model's names and
 * addresses, until Review).
 *
 * detect (settings: types, packs, home regions) → confirmed items of the
 * masked types, each distinct value once → vault prepare → generate (sliced,
 * so no task runs long) → prompt checks → vault commit (a taken stand-in
 * moves that value to its next attempt) → rewrite. Any failure rejects, so
 * the send is blocked and the prompt stays as it was.
 *
 * "Possible" detections are not masked until the Review panel (P9); they are
 * counted in the report. Well-known public names (`kept`) are left as
 * written and counted, unless the same value was masked earlier in the
 * conversation: a value masked once is always masked, or the request safety
 * net would stop the request that carries it.
 *
 * TR-S3 checks made here (the vault checks stored stand-ins and stored real
 * values): a stand-in must not equal any value detected in the prompt (of
 * any type, compared by letters and digits, and by normal form for its own
 * type), must not appear in the rest of the prompt, and two new stand-ins
 * of one send must differ. A PERSON stand-in's name parts must also differ
 * from every real name part of the prompt and the conversation, from the
 * other stand-ins' parts, and from the words of the rest of the prompt, so
 * a single name part restores to one real name only.
 *
 * Linked values: an EMAIL whose local part spells a PERSON value of the
 * send or the conversation is built from that person's stand-in (persons
 * are issued first), and every address at one real domain gets the same
 * stand-in domain.
 *
 * Dates of birth: every writing of one date shares a mapping (the normal
 * form is the date), and each occurrence gets the stand-in date written
 * the way that occurrence is written (read in the stand-in's stored order).
 *
 * A reading that cannot produce a stand-in (a card length with no published
 * test number left, a type without a generator, every attempt taken) gives
 * way to the span's next reading that can (an 18-digit Chinese ID that also
 * passes the Luhn check as a UnionPay number): the send is retried with that
 * reading. Only when no reading of the span can is the send blocked, with
 * the first reading's error.
 */
import type { Detection, EntityType } from '../shared/entities.ts';
import type { MaskItem } from '../shared/vault-protocol.ts';
import { calendarDay } from './dates/calendar.ts';
import {
  birthDateBounds,
  isDateOrder,
  parseDateWriting,
  readAs,
  readDate,
  writeAs,
} from './dates/writing.ts';
import type { Checkpoint } from './detect/schedule.ts';
import { isSpikeStandIn } from './spike-standin.ts';
import { emailDomain, emailMatchesPerson } from './names/email-links.ts';
import { nameParts } from './names/parts.ts';
import { publicNameKey } from './detect/public-names.ts';
import { scoreRisk, type RiskResult } from './risk/score.ts';
import {
  defaultAction,
  reasonFor,
  type ReviewAnswer,
  ReviewCancelled,
  type ReviewHook,
  type ReviewItem,
  type ReviewReason,
  type ReviewStatus,
} from './review/types.ts';
import type {
  PersonLink,
  StandIn,
  StandInLinks,
  StandInRequest,
} from './surrogate/types.ts';

/** Attempts per value before the send is blocked. */
export const MAX_STAND_IN_ATTEMPTS = 20;

/** Types with stand-in generators: the types masked live. */
export const MASKABLE_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  'PERSON',
  'ORG',
  'ADDRESS',
  'DOB',
  'EMAIL',
  'PHONE',
  'CARD',
  'BANK',
  'SECRET',
  'NATIONAL_ID',
  'IP',
  'CRYPTO',
  /** The user's custom terms (F6). */
  'CUSTOM',
  /** Sentences about the user's concepts (FB-1.4). */
  'CONCEPT',
]);

export type PreparedValue =
  /** Stored: its stand-in and stand-in-side variants (a DOB's order). */
  | { kind: 'existing'; standIn: string; variants: readonly string[] }
  | {
      kind: 'new';
      seed: Uint8Array;
      number: number;
      /** The stand-in the site gave this value first (P8.4), tried first. */
      site?: SiteStandInOffer | null;
    };

/** A site's stand-in for a value, as the vault offers it. */
export interface SiteStandInOffer {
  readonly standIn: string;
  readonly variants: readonly string[];
  readonly locale: string | null;
}

export interface CommitEntry {
  item: MaskItem;
  standIn: string;
  standInNormalised: string;
  /** PERSON: the stand-in's name parts; DOB: its order (stored as variants). */
  variants: readonly string[];
  /** The word-list locale the stand-in came from. */
  locale: string | null;
  /** EMAIL: the stand-in of the PERSON it belongs to. */
  parent: string | null;
}

export type CommittedValue =
  | { kind: 'inserted'; standIn: string }
  | { kind: 'existing'; standIn: string; variants: readonly string[] }
  | { kind: 'taken' };

/** A value's stand-in as issued, with its stand-in-side variants. */
export interface IssuedStandIn {
  readonly value: string;
  readonly variants: readonly string[];
}

/** The current conversation's vault, for one masking. */
export interface IssueVault {
  prepare(
    items: readonly MaskItem[],
  ): Promise<{ dateOffsetDays: number; values: readonly PreparedValue[] }>;
  /**
   * Stores new stand-ins and counts the reuse of stored ones (every send
   * commits once, so the conversation is marked as used). `missing`: reused
   * values no longer stored.
   */
  commit(
    entries: readonly CommitEntry[],
    reused: readonly MaskItem[],
  ): Promise<{ values: readonly CommittedValue[]; missing: number }>;
}

/**
 * Thrown when values looked up earlier (e.g. while the user typed) have been
 * deleted from the vault since: the caller looks them up again.
 */
export class StaleStandInsError extends Error {
  constructor() {
    super('stale');
    this.name = 'StaleStandInsError';
  }
}

export type StandInFactory = (
  request: StandInRequest,
  seed: Uint8Array,
  attempt: number,
) => StandIn | null;

/** The parts of a request that decide which word lists it needs. */
export type WordRequest = Pick<
  StandInRequest,
  'type' | 'value' | 'country' | 'links'
>;

/** The stand-in engine of the detection module. */
export interface StandInEngine {
  /** Loads the word lists these requests need; rejects if one cannot load. */
  load(requests: readonly WordRequest[]): Promise<void>;
  standIn: StandInFactory;
  /**
   * A stand-in's normal form under its value's rules (for a site's stand-in
   * offered by the vault, P8.4); without it the offer is not used.
   */
  normalise?: (item: MaskItem, standIn: string) => string;
}

/** A value already issued in the conversation (memory only). */
export interface IssuedValue {
  readonly type: EntityType;
  readonly real: string;
  readonly standIn: string;
}

/** Thrown when a value has no free stand-in after MAX_STAND_IN_ATTEMPTS. */
export class StandInsExhaustedError extends Error {
  constructor() {
    super('exhausted');
    this.name = 'StandInsExhaustedError';
  }
}

/**
 * Errors that mean "this reading has no stand-in" (matched by name: the
 * engine's errors come from the detection module, another bundle).
 */
const NO_STAND_IN_ERRORS: ReadonlySet<string> = new Set([
  'StandInsExhaustedError',
  'TestCardsExhaustedError',
  'StandInError',
]);

/**
 * Thrown by issueStandIns when the item at `index` cannot get a stand-in in
 * its reading; `cause` says why. The pipeline then tries the span's next
 * reading.
 */
export class NoStandInError extends Error {
  readonly index: number;
  override readonly cause: Error;

  constructor(index: number, cause: Error) {
    super('no-stand-in');
    this.name = 'NoStandInError';
    this.index = index;
    this.cause = cause;
  }
}

/** Time spent per phase of one send, in ms. */
export interface PipelineTimings {
  rules: number;
  prepare: number;
  generate: number;
  commit: number;
  total: number;
}

export interface PipelineReport {
  timings: PipelineTimings;
  /** Distinct values masked. */
  masked: number;
  /** "Possible" detections of masked types, left as they are. */
  possible: number;
  /**
   * Dates of birth masked whose numbers allowed two dates, read in the home
   * region's order.
   */
  ambiguousDates: number;
  /**
   * Card stand-ins borrowed from a related brand (the value's own brand and
   * length used up in the conversation).
   */
  cardFallbacks: number;
  /**
   * Values masked in another reading of their span, the first having no
   * stand-in (e.g. an 18-digit number masked as an ID, not a card).
   */
  nextReadings: number;
  /** Well-known public names left as written. */
  kept: number;
  /** Spans masked because the value was masked in an earlier chat. */
  carried: number;
  /** Spans masked from the name lists (names the model missed). */
  dictionary: number;
  /** New values given the stand-in their site gave them first (P8.4). */
  siteReused?: number;
  /** Name parts typed alone masked as a known person's part (P8.4). */
  siteParts?: number;
  /** Candidate name parts the site does not know as one person's. */
  partsSkipped?: number;
  /** Site stand-ins that did not fit here (another one was generated). */
  siteFallbacks?: number;
  /** Values the user chose to send as written (Review panel). */
  released?: number;
  /** New values given the user's own stand-in (FB-3). */
  own?: number;
  /** True when the Review panel was shown for this send. */
  reviewed?: boolean;
  /** The sent message's risk (level and category names only). */
  risk?: RiskResult;
}

/**
 * True when a kept detection's value was masked before in the conversation
 * (same type, same name once titles, case and accents are set aside).
 */
export function maskedBefore(
  detection: Detection,
  issued: readonly IssuedValue[],
): boolean {
  const key = publicNameKey(detection.value);
  return issued.some(
    (value) =>
      value.type === detection.type && publicNameKey(value.real) === key,
  );
}

/**
 * True for a detection the pipeline masks: a confirmed value of a masked
 * type that is not already a stand-in (issued in this conversation, or the
 * email stand-in format of an earlier page load). The request safety net's
 * message check uses the same rule, so it blocks exactly what a send would
 * have masked. A kept public name counts only when `wasMasked` says it was
 * masked before in the conversation.
 */
export function needsMasking(
  detection: Detection,
  types: ReadonlySet<EntityType>,
  isIssued: (value: string) => boolean,
  wasMasked: (detection: Detection) => boolean = () => false,
): boolean {
  return (
    types.has(detection.type) &&
    detection.status === 'confirmed' &&
    (detection.kept === undefined || wasMasked(detection)) &&
    !isIssued(detection.value) &&
    !isSpikeStandIn(detection.value)
  );
}

/**
 * Letters and digits of any script (NFKC), lower case: how stand-ins are
 * compared with text. Keeping only ASCII would make a Chinese or Arabic
 * stand-in empty, and an empty form "occurs" everywhere.
 */
function compact(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/** What the prompt holds besides the values masked (for TR-S3). */
export interface PromptView {
  /** Compact forms of every value detected in the prompt. */
  readonly detected: ReadonlySet<string>;
  /** Normal forms of the values to mask, by type. */
  readonly normalised: ReadonlySet<string>;
  /** The rest of the prompt (detected spans removed), compact. */
  readonly rest: string;
  /** The rest's words, lower case. */
  readonly words: ReadonlySet<string>;
  /**
   * Name parts a PERSON stand-in must not use (lower case): the real names'
   * of the prompt and the conversation, and the conversation's stand-ins'.
   * Parts chosen during the send are added.
   */
  readonly nameParts: Set<string>;
}

const WORDS = /[\p{L}\p{M}]+/gu;

export function promptView(
  text: string,
  detections: readonly Detection[],
  items: readonly MaskItem[],
  issued: readonly IssuedValue[] = [],
): PromptView {
  const spans = [...detections].sort((a, b) => a.start - b.start);
  let rest = '';
  const words = new Set<string>();
  const addWords = (part: string): void => {
    for (const word of part.match(WORDS) ?? []) words.add(word.toLowerCase());
  };
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    // A separator that compact() drops would join the text around the
    // span; "|" never appears in a compact stand-in.
    rest += `${compact(text.slice(cursor, span.start))}|`;
    addWords(text.slice(cursor, span.start));
    cursor = span.end;
  }
  rest += compact(text.slice(cursor));
  addWords(text.slice(cursor));
  const parts = new Set<string>();
  const addParts = (name: string): void => {
    for (const part of nameParts(name)) parts.add(part.toLowerCase());
  };
  for (const item of items) if (item.type === 'PERSON') addParts(item.value);
  for (const value of issued) {
    if (value.type !== 'PERSON') continue;
    addParts(value.real);
    addParts(value.standIn);
  }
  return {
    words,
    nameParts: parts,
    detected: new Set(detections.map((detection) => compact(detection.value))),
    normalised: new Set(
      items.map((item) => `${item.type}\u0000${item.normalised}`),
    ),
    rest,
  };
}

/** True when the stand-in is free as far as the prompt is concerned. */
export function fitsPrompt(
  view: PromptView,
  type: EntityType,
  standIn: StandIn,
): boolean {
  const form = compact(standIn.value);
  return (
    !view.detected.has(form) &&
    !view.normalised.has(`${type}\u0000${standIn.normalised}`) &&
    !view.rest.includes(form) &&
    // A person's stand-in parts never equal a real part or a prompt word
    // (TR-S3); an email's pieces (stored for derived names) follow its
    // person or the word lists and are checked when restoring instead.
    (type !== 'PERSON' ||
      standIn.parts.every((part) => {
        const lower = part.toLowerCase();
        return !view.nameParts.has(lower) && !view.words.has(lower);
      }))
  );
}

interface Pending {
  index: number;
  item: MaskItem;
  seed: Uint8Array;
  number: number;
  attempt: number;
  /** The site's stand-in, until it has been tried (P8.4). */
  site: SiteStandInOffer | null;
  /** True while the entry being committed is the site's stand-in. */
  fromSite: boolean;
  /** True when that offer is the user's own stand-in (FB-3). */
  own: boolean;
}

/** How the values of one send relate to each other. */
export interface IssueRelations {
  /** Items of a higher stage are issued after every lower stage's. */
  stageOf(item: MaskItem): number;
  /** The values this item's stand-in must agree with. */
  linksOf(item: MaskItem): StandInLinks | undefined;
  /** A stand-in was picked for the item (it may still be taken). */
  chosen(item: MaskItem, standIn: StandIn): void;
  /** The item's stand-in is final (stored now or before). */
  issued(item: MaskItem, standIn: string): void;
}

const NO_RELATIONS: IssueRelations = {
  stageOf: () => 0,
  linksOf: () => undefined,
  chosen: () => undefined,
  issued: () => undefined,
};

export interface IssueOptions {
  standIn: StandInFactory;
  /** Loads the word lists the requests need, before they are generated. */
  load?: (requests: readonly StandInRequest[]) => Promise<void>;
  relations?: IssueRelations;
  fits: (item: MaskItem, standIn: StandIn) => boolean;
  now: number;
  /** Called between values, so long runs of generation yield (8 ms slices). */
  checkpoint?: Checkpoint;
  /** Monotonic ms clock for the timings. */
  clock?: () => number;
  /** Receives the time spent in each step (added up over rounds). */
  timings?: Pick<PipelineTimings, 'prepare' | 'generate' | 'commit'>;
  /** Counts stand-ins committed that were borrowed (card fallbacks). */
  counts?: {
    fallbacks: number;
    siteReused?: number;
    siteFallbacks?: number;
    own?: number;
  };
  /**
   * The normal form of a stand-in under its value's rules (the detection
   * module's), for a site's stand-in offered by the vault; without it the
   * offer is not used (P8.4).
   */
  normalise?: (item: MaskItem, standIn: string) => string;
  /**
   * The user's own stand-in for a value new to the conversation (FB-3),
   * tried before the site's (it passes the same checks, else a stand-in is
   * generated as usual).
   */
  own?: (item: MaskItem) => string | undefined;
}

/**
 * One stand-in per item, in order: stored ones as they are, new ones
 * generated, checked and committed, retrying taken ones with the next
 * attempt, stage by stage (see IssueRelations). Deterministic for a seed:
 * the same collisions give the same stand-ins.
 */
export async function issueStandIns(
  items: readonly MaskItem[],
  vault: IssueVault,
  options: IssueOptions,
): Promise<IssuedStandIn[]> {
  const clock = options.clock ?? (() => 0);
  const countSiteFallback = (): void => {
    if (options.counts !== undefined) {
      options.counts.siteFallbacks = (options.counts.siteFallbacks ?? 0) + 1;
    }
  };
  const timings = options.timings ?? { prepare: 0, generate: 0, commit: 0 };
  const relations = options.relations ?? NO_RELATIONS;
  let started = clock();
  const prepared = await vault.prepare(items);
  timings.prepare += clock() - started;
  if (prepared.values.length !== items.length) {
    throw new RangeError('one prepared value per item expected');
  }
  const standIns: (IssuedStandIn | undefined)[] = [];
  const stages = new Map<number, Pending[]>();
  let reused: MaskItem[] = [];
  for (const [index, value] of prepared.values.entries()) {
    const item = items[index];
    if (item === undefined) throw new RangeError('missing item');
    if (value.kind === 'existing') {
      standIns[index] = { value: value.standIn, variants: value.variants };
      reused.push(item);
      relations.issued(item, value.standIn);
    } else {
      const stage = relations.stageOf(item);
      const own = options.own?.(item);
      stages.set(stage, [
        ...(stages.get(stage) ?? []),
        {
          seed: value.seed,
          number: value.number,
          index,
          item,
          attempt: 0,
          site:
            own === undefined
              ? (value.site ?? null)
              : {
                  standIn: own,
                  variants: item.type === 'PERSON' ? nameParts(own) : [],
                  locale: null,
                },
          fromSite: false,
          own: own !== undefined,
        },
      ]);
    }
  }

  const requestOf = (entry: Pending): StandInRequest => {
    const links = relations.linksOf(entry.item);
    return {
      ...entry.item,
      dateOffsetDays: prepared.dateOffsetDays,
      number: entry.number,
      now: options.now,
      ...(links === undefined ? {} : { links }),
    };
  };

  // The first round runs even without new values: it counts the reuse.
  let first = true;
  const order = [...stages.keys()].sort((a, b) => a - b);
  if (order.length === 0) order.push(0);
  for (const stage of order) {
    let pending = stages.get(stage) ?? [];
    while (pending.length > 0 || first) {
      const chosen = new Set(
        standIns.flatMap((standIn) =>
          standIn === undefined ? [] : [compact(standIn.value)],
        ),
      );
      if (pending.length > 0) await options.load?.(pending.map(requestOf));
      const entries: CommitEntry[] = [];
      /** Per entry: a card number borrowed from a related brand. */
      const borrowed: boolean[] = [];
      for (const entry of pending) {
        const waiting = options.checkpoint?.();
        if (waiting !== undefined) await waiting;
        started = clock();
        // Built now: a stand-in domain chosen earlier in this round applies.
        const request = requestOf(entry);
        // The site's stand-in first (the same in every chat of the site),
        // when it passes every check here; else generated as before.
        const offer = entry.site;
        entry.site = null;
        entry.fromSite = false;
        const ownOffer = entry.own;
        entry.own = false;
        if (offer !== null && options.normalise !== undefined) {
          const standIn: StandIn = {
            value: offer.standIn,
            normalised: options.normalise(entry.item, offer.standIn),
            reserved: false,
            locale: offer.locale,
            parts: [...offer.variants],
          };
          if (
            !chosen.has(compact(standIn.value)) &&
            options.fits(entry.item, standIn)
          ) {
            chosen.add(compact(standIn.value));
            relations.chosen(entry.item, standIn);
            borrowed.push(false);
            entry.fromSite = true;
            entry.own = ownOffer;
            entries.push({
              item: entry.item,
              standIn: standIn.value,
              standInNormalised: standIn.normalised,
              variants: standIn.parts,
              locale: standIn.locale,
              parent: request.links?.person?.standIn ?? null,
            });
            timings.generate += clock() - started;
            continue;
          }
          countSiteFallback();
        }
        for (;;) {
          if (entry.attempt >= MAX_STAND_IN_ATTEMPTS) {
            throw new NoStandInError(entry.index, new StandInsExhaustedError());
          }
          let standIn: StandIn | null;
          try {
            standIn = options.standIn(request, entry.seed, entry.attempt);
          } catch (error) {
            if (error instanceof Error && NO_STAND_IN_ERRORS.has(error.name)) {
              throw new NoStandInError(entry.index, error);
            }
            throw error;
          }
          if (
            standIn !== null &&
            !chosen.has(compact(standIn.value)) &&
            options.fits(entry.item, standIn)
          ) {
            chosen.add(compact(standIn.value));
            relations.chosen(entry.item, standIn);
            borrowed.push(standIn.fallback === true);
            entries.push({
              item: entry.item,
              standIn: standIn.value,
              standInNormalised: standIn.normalised,
              variants: standIn.parts,
              locale: standIn.locale,
              parent: request.links?.person?.standIn ?? null,
            });
            break;
          }
          entry.attempt += 1;
        }
        timings.generate += clock() - started;
      }
      started = clock();
      const { values: committed, missing } = await vault.commit(
        entries,
        reused,
      );
      timings.commit += clock() - started;
      if (missing > 0) throw new StaleStandInsError();
      first = false;
      reused = [];
      if (committed.length !== entries.length) {
        throw new RangeError('one commit result per entry expected');
      }
      const next: Pending[] = [];
      for (const [position, result] of committed.entries()) {
        const entry = pending[position];
        if (entry === undefined) throw new RangeError('missing entry');
        if (result.kind === 'taken') {
          // A taken site stand-in: generation starts at its first attempt.
          if (entry.fromSite) countSiteFallback();
          else entry.attempt += 1;
          next.push(entry);
        } else {
          if (result.kind === 'inserted' && entry.fromSite) {
            if (options.counts !== undefined) {
              if (entry.own) {
                options.counts.own = (options.counts.own ?? 0) + 1;
              } else {
                options.counts.siteReused =
                  (options.counts.siteReused ?? 0) + 1;
              }
            }
          }
          if (result.kind === 'inserted' && borrowed[position] === true) {
            if (options.counts !== undefined) options.counts.fallbacks += 1;
          }
          standIns[entry.index] = {
            value: result.standIn,
            variants:
              result.kind === 'existing'
                ? result.variants
                : (entries[position]?.variants ?? []),
          };
          relations.issued(entry.item, result.standIn);
        }
      }
      pending = next;
    }
  }

  return standIns.map((standIn) => {
    if (standIn === undefined) throw new RangeError('missing stand-in');
    return standIn;
  });
}

/**
 * Links between the values of one send and the conversation's: emails to
 * persons (issued first), real email domains to stand-in domains, and the
 * name parts chosen so far (TR-S3).
 */
export function issueRelations(
  items: readonly MaskItem[],
  issued: readonly IssuedValue[],
  view: PromptView,
): IssueRelations {
  const persons: PersonLink[] = issued
    .filter((value) => value.type === 'PERSON')
    .map((value) => ({ real: value.real, standIn: value.standIn }));
  const domains = new Map<string, string>();
  for (const value of issued) {
    if (value.type === 'EMAIL') {
      domains.set(emailDomain(value.real), emailDomain(value.standIn));
    }
  }
  const sendPersons = items.filter((item) => item.type === 'PERSON');
  return {
    stageOf: (item) =>
      item.type === 'EMAIL' &&
      sendPersons.some((person) => emailMatchesPerson(item.value, person.value))
        ? 1
        : 0,
    linksOf: (item) => {
      if (item.type !== 'EMAIL') return undefined;
      const person = persons.find((link) =>
        emailMatchesPerson(item.value, link.real),
      );
      const domain = domains.get(emailDomain(item.value));
      if (person === undefined && domain === undefined) return undefined;
      return {
        ...(person === undefined ? {} : { person }),
        ...(domain === undefined ? {} : { domain }),
      };
    },
    chosen: (item, standIn) => {
      if (item.type === 'EMAIL') {
        const real = emailDomain(item.value);
        if (!domains.has(real)) domains.set(real, emailDomain(standIn.value));
      }
      if (item.type !== 'PERSON') return;
      for (const part of standIn.parts) view.nameParts.add(part.toLowerCase());
    },
    issued: (item, standIn) => {
      // This send's persons come first: an address names the person
      // written next to it before one from earlier in the chat.
      if (item.type === 'PERSON')
        persons.unshift({ real: item.value, standIn });
    },
  };
}

/**
 * Name parts typed alone that the site's vault knows (P8.4): the guarded
 * candidate words, and whether the vault holds each as one person's part.
 */
export interface SiteNameParts {
  candidates: (
    text: string,
    detections: readonly Detection[],
  ) => Promise<readonly { start: number; end: number; value: string }[]>;
  known: (items: readonly MaskItem[]) => Promise<readonly boolean[]>;
}

export interface PipelineOptions {
  /** The rule detector run on a prompt (the detection module's analyzer). */
  detect: (text: string) => Promise<readonly Detection[]>;
  /** Single name parts the site knows (P8.4); none without it. */
  siteNames?: SiteNameParts;
  /** The vault normal form of a detection. */
  normalise: (detection: Detection) => string | Promise<string>;
  /**
   * The stand-in engine (the detection module's, so it waits for the module
   * to load; a load failure rejects and blocks the send).
   */
  engine: () => Promise<StandInEngine>;
  /**
   * Runs `issue` against the current conversation's vault and returns its
   * stand-ins (the vault session; it rejects if the conversation changed).
   */
  mask: (
    items: readonly MaskItem[],
    issue: (vault: IssueVault) => Promise<IssuedStandIn[]>,
  ) => Promise<readonly IssuedStandIn[]>;
  /** True for a stand-in already issued in the current conversation. */
  isIssued: (value: string) => boolean;
  /** The current conversation's issued values (links, TR-S3 name parts). */
  issued?: () => readonly IssuedValue[];
  /** The types masked now (settings, limited to MASKABLE_TYPES). */
  entityTypes: () => ReadonlySet<EntityType>;
  /** A fresh checkpoint per send, for slicing generation. */
  checkpoint?: () => Checkpoint;
  /** Monotonic ms clock (timings). */
  clock?: () => number;
  /** Wall-clock ms (birth-date shifts). */
  now?: () => number;
  /** Receives each masked send's report (counts and timings only). */
  report?: (report: PipelineReport) => void;
  /**
   * Looks values up in the vault without storing anything (the session's
   * peek), so a Send of the same draft needs only the commit.
   */
  peek?: (items: readonly MaskItem[]) => Promise<void>;
  /**
   * Told how a masked prompt was rewritten (spans of the original and their
   * replacements), so the NER results of its sentences carry over to the
   * rewritten text.
   */
  rewritten?: (original: string, rewrites: readonly Rewrite[]) => void;
  /**
   * The user's own stand-in for a value (FB-3, their always-mask rule),
   * offered for values new to the conversation.
   */
  ownStandIn?: (item: MaskItem) => string | undefined;
  /**
   * The Review panel (P9). Shown before masking when the send asks for it
   * (the status mark, a shortcut) or when the prompt holds "possible"
   * values, which then need the user's choice; without it, possible values
   * are left as written and counted, as before.
   */
  review?: ReviewHook;
  /**
   * Masking without storing anything, for the panel's preview: `issue` runs
   * against the conversation's vault with commits answered in memory, so
   * the stand-ins shown are the ones a send stores (unless another tab
   * takes one meanwhile).
   */
  preview?: (
    items: readonly MaskItem[],
    issue: (vault: IssueVault) => Promise<IssuedStandIn[]>,
  ) => Promise<readonly IssuedStandIn[]>;
  /**
   * Told, before the masked prompt is returned, which values the user let
   * go as written in it (the request net lets exactly those through in
   * exactly that text).
   */
  released?: (sent: string, items: readonly MaskItem[]) => void;
  /** Why a detection is in the panel's list (default: its source). */
  reasonOf?: (detection: Detection) => ReviewReason;
  /** Each send's masked values (types and stand-ins; memory only). */
  masked?: (entries: readonly MaskedEntry[]) => void;
  /**
   * The risk meter (TR-K1–K3): on, and whether a High risk opens the
   * panel before the send (U10). Absent: no risk is computed.
   */
  risk?: () => { readonly enabled: boolean; readonly confirmOnHigh: boolean };
}

/** What a send asks of the pipeline. */
export interface TransformOptions {
  /** Show the Review panel even without possible values. */
  readonly review?: boolean;
  /** Show it whenever a value would be masked ("Review every send"). */
  readonly reviewIfMasked?: boolean;
  /**
   * False when the panel never opens by itself (review mode off): possible
   * values are then masked without asking.
   */
  readonly reviewPossible?: boolean;
}

/** One value a send masked, as the status mark's summary shows it. */
export interface MaskedEntry {
  readonly type: EntityType;
  readonly standIn: string;
}

/** [start, end) of the original prompt was replaced by `text`. */
export interface Rewrite {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface Pipeline {
  /**
   * Replaces each confirmed value of a masked type with its stand-in, and
   * what the user chose to mask in the Review panel. Rejects with
   * ReviewCancelled when the user closed the panel.
   */
  transform: (text: string, options?: TransformOptions) => Promise<string>;
  /**
   * The work a Send of this draft would do before storing anything: detect
   * (cached by the analyzer) and look the values up (peek). `found` gets
   * the values a Send would mask (each once; memory only) as soon as they
   * are known, before the lookups, which may fail.
   */
  prepare: (
    text: string,
    found?: (items: readonly MaskItem[]) => void,
  ) => Promise<void>;
}

/** Identifies one value for the vault: type, subtype and normal form. */
function itemKey(item: MaskItem): string {
  return JSON.stringify([item.type, item.subtype, item.normalised]);
}

/**
 * The text that replaces one occurrence: the stand-in, and for a date of
 * birth the stand-in date written the way this occurrence is written (the
 * stand-in as issued when either cannot be read).
 */
function replacementFor(
  detection: Detection,
  standIn: IssuedStandIn,
  now: number,
): string {
  if (detection.type !== 'DOB') return standIn.value;
  const today = calendarDay(now);
  const [order] = standIn.variants;
  const writing = parseDateWriting(standIn.value);
  const date =
    isDateOrder(order) && writing !== null
      ? readAs(writing, order, today)
      : null;
  const here = readDate(
    detection.value,
    detection.country,
    today,
    birthDateBounds(today),
  );
  if (date === null || here === null) return standIn.value;
  return writeAs(here.writing, here.order, date) ?? standIn.value;
}

/**
 * Types whose readings are vouched for by a check digit: a span read as one
 * of them may be masked in another of them instead (a card number that is
 * also an ID). A weaker reading (a 13-digit card as a foreign phone number)
 * is never used: such a card blocks the send.
 */
const NEXT_READING_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  'CARD',
  'BANK',
  'NATIONAL_ID',
]);

/**
 * The other readings of a detection's span that the pipeline could mask
 * instead, most likely first, as detections of the same text: checksum
 * formats (NEXT_READING_TYPES) of masked types, read from one of them.
 */
function otherReadings(
  detection: Detection,
  types: ReadonlySet<EntityType>,
): Detection[] {
  if (!NEXT_READING_TYPES.has(detection.type)) return [];
  return detection.alternatives
    .filter(
      (reading) =>
        types.has(reading.type) &&
        NEXT_READING_TYPES.has(reading.type) &&
        (reading.type !== detection.type ||
          reading.subtype !== detection.subtype ||
          reading.country !== detection.country),
    )
    .map((reading) => ({
      ...detection,
      type: reading.type,
      subtype: reading.subtype,
      country: reading.country,
      confidence: reading.confidence,
      alternatives: [],
    }));
}

/** A date of birth whose numbers allowed two dates. */
function isAmbiguousDate(detection: Detection, now: number): boolean {
  if (detection.type !== 'DOB') return false;
  const today = calendarDay(now);
  return (
    readDate(detection.value, detection.country, today, birthDateBounds(today))
      ?.ambiguous === true
  );
}

export function createPipeline(options: PipelineOptions): Pipeline {
  const { normalise, isIssued } = options;
  /** Candidates of the last detection that the site did not know. */
  let partsSkipped = 0;
  /**
   * The detector's findings, plus single name parts the site's vault knows
   * as one person's (confirmed, source 'site'); other candidates are left
   * as written and counted.
   */
  const detect = async (text: string): Promise<readonly Detection[]> => {
    const found = await options.detect(text);
    partsSkipped = 0;
    const site = options.siteNames;
    if (site === undefined || !options.entityTypes().has('PERSON')) {
      return found;
    }
    const candidates = await site.candidates(text, found);
    if (candidates.length === 0) return found;
    const detections: Detection[] = candidates.map((candidate) => ({
      type: 'PERSON',
      subtype: null,
      country: null,
      start: candidate.start,
      end: candidate.end,
      value: candidate.value,
      confidence: 1,
      validated: false,
      source: 'site',
      status: 'confirmed',
      alternatives: [],
    }));
    const items: MaskItem[] = [];
    for (const detection of detections) {
      items.push({
        type: 'PERSON',
        subtype: null,
        country: null,
        value: detection.value,
        normalised: await normalise(detection),
      });
    }
    const known = await site.known(items);
    const added = detections.filter((_, index) => known[index] === true);
    partsSkipped = detections.length - added.length;
    if (added.length === 0) return found;
    return [...found, ...added].sort((a, b) => a.start - b.start);
  };
  const clock = options.clock ?? (() => 0);
  const now = options.now ?? Date.now;

  /** The values a Send of these detections masks, each once. */
  const collect = async (detections: readonly Detection[]) => {
    // Read after detection, which waits for the settings to load.
    const types = options.entityTypes();
    const spans: { detection: Detection; key: string }[] = [];
    const items = new Map<string, MaskItem>();
    /** Each item's other readings of its span, most likely first. */
    const others = new Map<string, Detection[]>();
    let possible = 0;
    let ambiguousDates = 0;
    let kept = 0;
    let carried = 0;
    let dictionary = 0;
    const issued = options.issued?.() ?? [];
    const wasMasked = (detection: Detection): boolean =>
      maskedBefore(detection, issued);
    for (const detection of detections) {
      if (types.has(detection.type) && detection.status === 'possible') {
        possible += 1;
      }
      if (
        types.has(detection.type) &&
        detection.status === 'confirmed' &&
        detection.kept !== undefined &&
        !wasMasked(detection)
      ) {
        kept += 1;
      }
      if (!needsMasking(detection, types, isIssued, wasMasked)) continue;
      const item: MaskItem = {
        type: detection.type,
        subtype: detection.subtype,
        country: detection.country,
        value: detection.value,
        normalised: await normalise(detection),
      };
      const key = itemKey(item);
      if (isAmbiguousDate(detection, now())) ambiguousDates += 1;
      // Each value goes to the vault once, however often it appears.
      if (!items.has(key)) {
        items.set(key, item);
        others.set(key, otherReadings(detection, types));
      }
      spans.push({ detection, key });
      if (detection.source === 'carried') carried += 1;
      if (detection.source === 'dictionary') dictionary += 1;
    }
    return {
      spans,
      items,
      others,
      possible,
      ambiguousDates,
      kept,
      carried,
      dictionary,
    };
  };

  const prepare = async (
    text: string,
    found?: (items: readonly MaskItem[]) => void,
  ): Promise<void> => {
    const { items } = await collect(await detect(text));
    const values = [...items.values()];
    found?.(values);
    if (values.length === 0) return;
    // The word lists a Send of this draft needs, loaded ahead.
    await (await options.engine()).load(values);
    await options.peek?.(values);
  };

  /**
   * The values the Review panel lists besides those masked by default:
   * "possible" values and kept public names of the masked types (not
   * stand-ins, not overlapping a span already masked).
   */
  const reviewExtras = async (
    detections: readonly Detection[],
    masked: readonly { detection: Detection }[],
  ) => {
    const types = options.entityTypes();
    const out: {
      detection: Detection;
      key: string;
      item: MaskItem;
      status: ReviewStatus;
    }[] = [];
    for (const detection of detections) {
      if (!types.has(detection.type)) continue;
      const status: ReviewStatus | null =
        detection.status === 'possible'
          ? 'possible'
          : detection.kept !== undefined
            ? 'kept'
            : null;
      if (status === null) continue;
      if (isIssued(detection.value) || isSpikeStandIn(detection.value)) {
        continue;
      }
      // A sentence about a concept (FB-1.4) holds the values masked inside
      // it: listed all the same (masked whole, or sent with them masked).
      if (
        detection.type !== 'CONCEPT' &&
        masked.some(
          (span) =>
            span.detection.start < detection.end &&
            detection.start < span.detection.end,
        )
      ) {
        continue;
      }
      const item: MaskItem = {
        type: detection.type,
        subtype: detection.subtype,
        country: detection.country,
        value: detection.value,
        normalised: await normalise(detection),
      };
      out.push({ detection, key: itemKey(item), item, status });
    }
    return out;
  };

  const transform = async (
    text: string,
    request: TransformOptions = {},
  ): Promise<string> => {
    const started = clock();
    const detections = await detect(text);
    const rules = clock() - started;
    const collected = await collect(detections);
    const { items, others, possible, ambiguousDates, kept, carried } =
      collected;
    let { spans } = collected;
    const { dictionary } = collected;
    const timings: PipelineTimings = {
      rules,
      prepare: 0,
      generate: 0,
      commit: 0,
      total: 0,
    };
    const issued = options.issued?.() ?? [];
    const counts = { fallbacks: 0, siteReused: 0, siteFallbacks: 0, own: 0 };
    /** The user's own stand-ins chosen in the panel for this send. */
    const chosenStandIns = new Map<string, string>();
    const released: MaskItem[] = [];
    let reviewed = false;

    /** Issues stand-ins for `list` through `run` (the vault, or a preview). */
    const issueAll = async (
      list: readonly MaskItem[],
      run: (
        items: readonly MaskItem[],
        issue: (vault: IssueVault) => Promise<IssuedStandIn[]>,
      ) => Promise<readonly IssuedStandIn[]>,
      at: number,
    ): Promise<readonly IssuedStandIn[]> => {
      const engine = await options.engine();
      const view = promptView(text, detections, list, issued);
      return run(list, (vault) =>
        issueStandIns(list, vault, {
          standIn: engine.standIn,
          load: (requests) => engine.load(requests),
          relations: issueRelations(list, issued, view),
          // A stand-in this conversation already uses is skipped here, so
          // it costs no commit round trip (the vault checks it again).
          fits: (item, standIn) =>
            !isIssued(standIn.value) && fitsPrompt(view, item.type, standIn),
          now: at,
          checkpoint: options.checkpoint?.(),
          clock,
          timings,
          counts,
          own: (item) =>
            chosenStandIns.get(itemKey(item)) ?? options.ownStandIn?.(item),
          ...(engine.normalise === undefined
            ? {}
            : { normalise: engine.normalise }),
        }),
      );
    };

    const review = options.review;
    const extras =
      review === undefined ? [] : await reviewExtras(detections, spans);
    const riskSetting = options.risk?.();
    const riskOn = riskSetting?.enabled === true;
    /** The risk if these spans are masked and these values go as written. */
    const riskWith = (
      masked: readonly { start: number; end: number }[],
      asWritten: readonly { type: EntityType }[],
    ): RiskResult => scoreRisk(text, masked, asWritten);
    const initialRisk = riskOn
      ? riskWith(
          [
            ...spans.map((span) => span.detection),
            ...extras
              .filter((extra) => extra.status === 'possible')
              .map((extra) => extra.detection),
          ],
          extras
            .filter((extra) => extra.status === 'kept')
            .map((extra) => extra.item),
        )
      : null;
    if (
      review !== undefined &&
      (request.review === true ||
        (initialRisk?.level === 'high' &&
          riskSetting?.confirmOnHigh === true) ||
        (request.reviewIfMasked === true && spans.length > 0) ||
        (request.reviewPossible !== false &&
          extras.some((extra) => extra.status === 'possible')))
    ) {
      reviewed = true;
      interface Candidate {
        item: MaskItem;
        status: ReviewStatus;
        detection: Detection;
        count: number;
      }
      const candidates = new Map<string, Candidate>();
      for (const { detection, key } of spans) {
        const known = candidates.get(key);
        const item = items.get(key);
        if (known !== undefined) known.count += 1;
        else if (item !== undefined) {
          candidates.set(key, {
            item,
            status: 'confirmed',
            detection,
            count: 1,
          });
        }
      }
      const extraSpans = new Map<string, Detection[]>();
      for (const extra of extras) {
        extraSpans.set(extra.key, [
          ...(extraSpans.get(extra.key) ?? []),
          extra.detection,
        ]);
        const known = candidates.get(extra.key);
        if (known !== undefined) known.count += 1;
        else {
          candidates.set(extra.key, {
            item: extra.item,
            status: extra.status,
            detection: extra.detection,
            count: 1,
          });
        }
      }
      const list = [...candidates.entries()];
      let shown: readonly IssuedStandIn[] = [];
      if (list.length > 0) {
        const preview = options.preview;
        if (preview === undefined) throw new RangeError('no preview');
        shown = await issueAll(
          list.map(([, candidate]) => candidate.item),
          preview,
          now(),
        );
      }
      const reviewItems: ReviewItem[] = list.map(([key, candidate], index) => {
        const standIn = shown[index]?.value ?? '';
        return {
          key,
          item: candidate.item,
          status: candidate.status,
          reason: (options.reasonOf ?? ((found) => reasonFor(found.source)))(
            candidate.detection,
          ),
          ...(candidate.detection.kept === undefined
            ? {}
            : { kept: candidate.detection.kept }),
          standIn,
          existing: standIn !== '' && isIssued(standIn),
          count: candidate.count,
          ...(candidate.detection.concept === undefined
            ? {}
            : { concept: candidate.detection.concept }),
        };
      });
      const reviewSpans = [
        ...spans.map(({ detection, key }) => ({
          start: detection.start,
          end: detection.end,
          key,
        })),
        ...extras.map(({ detection, key }) => ({
          start: detection.start,
          end: detection.end,
          key,
        })),
      ].sort((a, b) => a.start - b.start);
      const riskOf = (choices: ReviewAnswer): RiskResult => {
        const masked: { start: number; end: number }[] = [];
        const asWritten: { type: EntityType }[] = [];
        for (const [key, candidate] of list) {
          const action =
            choices.choices.get(key)?.action ?? defaultAction(candidate.status);
          if (action === 'release') {
            asWritten.push(candidate.item);
            continue;
          }
          for (const span of reviewSpans) {
            if (span.key === key) masked.push(span);
          }
        }
        return riskWith(masked, asWritten);
      };
      const answer = await review({
        text,
        items: reviewItems,
        spans: reviewSpans,
        requested: request.review === true,
        ...(initialRisk === null ? {} : { risk: initialRisk, riskOf }),
      });
      if (answer === null) throw new ReviewCancelled();
      for (const [key, candidate] of list) {
        const choice = answer.choices.get(key) ?? {
          action: defaultAction(candidate.status),
        };
        if (choice.action === 'release') {
          released.push(candidate.item);
          items.delete(key);
          spans = spans.filter((span) => span.key !== key);
          continue;
        }
        if (choice.standIn !== undefined) {
          chosenStandIns.set(key, choice.standIn);
        }
        if (!items.has(key)) {
          items.set(key, candidate.item);
          others.set(
            key,
            otherReadings(candidate.detection, options.entityTypes()),
          );
        }
        for (const detection of extraSpans.get(key) ?? []) {
          spans.push({ detection, key });
        }
      }
      spans.sort((a, b) => a.detection.start - b.detection.start);
    }

    // Review off: possible values are masked as their reading says.
    if (!reviewed && request.reviewPossible === false) {
      for (const extra of extras) {
        if (extra.status !== 'possible') continue;
        if (!items.has(extra.key)) {
          items.set(extra.key, extra.item);
          others.set(
            extra.key,
            otherReadings(extra.detection, options.entityTypes()),
          );
        }
        spans.push({ detection: extra.detection, key: extra.key });
      }
      spans.sort((a, b) => a.detection.start - b.detection.start);
    }

    const finish = (sent: string, masked: number): string => {
      if (released.length > 0) options.released?.(sent, released);
      const finalRisk = riskOn
        ? riskWith(
            spans.map((span) => span.detection),
            [
              ...released,
              ...extras
                .filter(
                  (extra) => extra.status === 'kept' && !items.has(extra.key),
                )
                .map((extra) => extra.item),
            ],
          )
        : null;
      timings.total = clock() - started;
      options.report?.({
        timings,
        masked,
        possible,
        ambiguousDates,
        cardFallbacks: counts.fallbacks,
        nextReadings,
        kept,
        carried,
        dictionary,
        siteReused: counts.siteReused,
        siteFallbacks: counts.siteFallbacks,
        siteParts: spans.filter((span) => span.detection.source === 'site')
          .length,
        partsSkipped,
        released: released.length,
        own: counts.own,
        reviewed,
        ...(finalRisk === null ? {} : { risk: finalRisk }),
      });
      return sent;
    };
    let nextReadings = 0;
    // A sentence about one of the user's concepts that is masked (FB-1.4)
    // takes the values inside it along: their spans go, and so do their
    // items unless the value appears outside such a sentence too. A
    // sentence sent as written keeps them (masked as usual).
    const sentences = spans.filter((span) => span.detection.type === 'CONCEPT');
    if (sentences.length > 0) {
      const inside = (span: { detection: Detection }): boolean =>
        span.detection.type !== 'CONCEPT' &&
        sentences.some(
          (outer) =>
            outer.detection.start <= span.detection.start &&
            span.detection.end <= outer.detection.end,
        );
      const dropped = new Set(
        spans.filter((span) => inside(span)).map((span) => span.key),
      );
      spans = spans.filter((span) => !inside(span));
      for (const key of dropped) {
        if (!spans.some((span) => span.key === key)) items.delete(key);
      }
    }
    if (spans.length === 0) return finish(text, 0);

    const masked = now();
    let unique = [...items.entries()];
    let standIns: readonly IssuedStandIn[];
    for (;;) {
      const uniqueItems = unique.map(([, item]) => item);
      try {
        standIns = await issueAll(uniqueItems, options.mask, masked);
        break;
      } catch (error) {
        if (!(error instanceof NoStandInError)) throw error;
        const [key] = unique[error.index] ?? [];
        const next = key === undefined ? undefined : others.get(key)?.[0];
        if (key === undefined || next === undefined) throw error.cause;
        // The span's next reading; values stored meanwhile are reused.
        const item: MaskItem = {
          type: next.type,
          subtype: next.subtype,
          country: next.country,
          value: next.value,
          normalised: await normalise(next),
        };
        const nextKey = itemKey(item);
        others.set(nextKey, others.get(key)?.slice(1) ?? []);
        for (const span of spans) if (span.key === key) span.key = nextKey;
        unique = unique.flatMap((entry): [string, MaskItem][] => {
          if (entry[0] !== key) return [entry];
          // Already masked in this reading by another span: one item.
          return unique.some(([other]) => other === nextKey)
            ? []
            : [[nextKey, item]];
        });
        nextReadings += 1;
      }
    }
    if (standIns.length !== unique.length) {
      throw new RangeError('one stand-in per item expected');
    }
    const byKey = new Map(
      unique.map(([key], index) => [key, standIns[index]] as const),
    );

    // One pass over the prompt, whatever the number of replacements.
    let out = '';
    let cursor = 0;
    const rewrites: Rewrite[] = [];
    for (const { detection, key } of spans) {
      const standIn = byKey.get(key);
      if (standIn === undefined) throw new RangeError('missing stand-in');
      const replacement = replacementFor(detection, standIn, masked);
      out += text.slice(cursor, detection.start) + replacement;
      rewrites.push({
        start: detection.start,
        end: detection.end,
        text: replacement,
      });
      cursor = detection.end;
    }
    options.rewritten?.(text, rewrites);
    options.masked?.(
      unique.map(([, item], index) => ({
        type: item.type,
        standIn: standIns[index]?.value ?? '',
      })),
    );
    return finish(out + text.slice(cursor), unique.length);
  };

  return { transform, prepare };
}
