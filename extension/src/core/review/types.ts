/**
 * The Review panel's contract with the send pipeline (P9): before masking,
 * the pipeline may show the user every value it found, with the stand-in
 * the AI would see, and mask what the user chooses. Pure types and rules;
 * the panel itself lives in src/ui/review.
 */
import type { DetectionSource, KeptReason } from '../../shared/entities.ts';
import type { MaskItem } from '../../shared/vault-protocol.ts';
import type { RiskResult } from '../risk/score.ts';

/** Why a value is in the list (shown to the user). */
export type ReviewReason =
  | 'rule'
  | 'model'
  | 'name-list'
  | 'carry-over'
  | 'site-record'
  | 'your-list'
  /** A sentence about one of the user's concepts (FB-1.4). */
  | 'concept';

export function reasonFor(source: DetectionSource): ReviewReason {
  switch (source) {
    case 'rule':
      return 'rule';
    case 'ner':
      return 'model';
    case 'dictionary':
      return 'name-list';
    case 'carried':
      return 'carry-over';
    case 'site':
      return 'site-record';
    case 'custom':
    case 'manual':
      return 'your-list';
    case 'concept':
      return 'concept';
  }
}

/**
 * confirmed: masked unless the user says otherwise. possible: unclear
 * whether it is personal data; the panel opens for it, masked by default.
 * kept: a well-known public name left as written unless the user masks it.
 */
export type ReviewStatus = 'confirmed' | 'possible' | 'kept';

export interface ReviewItem {
  /** The value's identity in this send (type, subtype, normal form). */
  readonly key: string;
  readonly item: MaskItem;
  readonly status: ReviewStatus;
  readonly reason: ReviewReason;
  readonly kept?: KeptReason;
  /** The stand-in the AI sees if it is masked. */
  readonly standIn: string;
  /** True when this chat already uses that stand-in for the value. */
  readonly existing: boolean;
  /** How often the value appears in the prompt. */
  readonly count: number;
  /** CONCEPT items: the id of the concept the sentence is about. */
  readonly concept?: string;
}

/** Where a listed value appears in the prompt. */
export interface ReviewSpan {
  readonly start: number;
  readonly end: number;
  readonly key: string;
}

export interface ReviewRequest {
  readonly text: string;
  readonly items: readonly ReviewItem[];
  /** Every occurrence of the listed values, in order. */
  readonly spans: readonly ReviewSpan[];
  /** True when the user asked for the panel (status mark, shortcut). */
  readonly requested: boolean;
  /** The message's re-identification risk with the default choices. */
  readonly risk?: RiskResult;
  /** The risk with these choices (the panel updates its warning). */
  readonly riskOf?: (answer: ReviewAnswer) => RiskResult;
}

/** What happens to a value in this send. */
export type ReviewAction = 'mask' | 'release';

export interface ReviewChoice {
  readonly action: ReviewAction;
  /** mask: the user's own stand-in for it (FB-3), checked and saved. */
  readonly standIn?: string;
}

export interface ReviewAnswer {
  /** By ReviewItem.key; a value without a choice gets its default. */
  readonly choices: ReadonlyMap<string, ReviewChoice>;
}

/** The panel; resolves null when the user cancels (nothing is sent). */
export type ReviewHook = (
  request: ReviewRequest,
) => Promise<ReviewAnswer | null>;

/** The default for a value nobody chose for: kept names go as written. */
export function defaultAction(status: ReviewStatus): ReviewAction {
  return status === 'kept' ? 'release' : 'mask';
}

/** Thrown by the pipeline when the user closed the panel without sending. */
export class ReviewCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ReviewCancelled';
  }
}
