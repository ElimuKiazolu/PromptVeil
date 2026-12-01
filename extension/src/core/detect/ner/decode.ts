/**
 * Turns per-token model labels into entity spans.
 *
 * - A word is a token plus the "##" pieces after it; it takes the label and
 *   probability of its first piece (pieces of one word cannot disagree).
 * - Words join into an entity while their labels continue it: B-X starts a new
 *   X; I-X continues an open X entity directly before it, else starts one
 *   (models sometimes skip the B-).
 * - Punctuation words at either end are dropped, except a full stop right
 *   after a short word ("J.", "Jr.", "Ltd."), which belongs to it.
 * - The score is the mean of the words' probabilities.
 */
import { isPunctuation, type TokenSpan } from './align.ts';
import type { NerKind, ParsedLabel } from './labels.ts';

export interface TokenPrediction {
  /** Index into the model's label list. */
  readonly label: number;
  /** Softmax probability of that label. */
  readonly score: number;
}

export interface DecodedEntity {
  readonly kind: NerKind;
  readonly start: number;
  readonly end: number;
  readonly score: number;
  /** Index (in the decoded token list) of the entity's first token. */
  readonly firstToken: number;
}

export class NerDecodeError extends Error {
  override readonly name = 'NerDecodeError';
}

interface Word {
  first: number;
  start: number;
  end: number;
  label: ParsedLabel;
  score: number;
  punctuation: boolean;
}

/** True when every code point of the value is punctuation. */
function isAllPunctuation(value: string): boolean {
  for (const char of value) {
    if (!isPunctuation(char)) return false;
  }
  return value !== '';
}

function words(
  text: string,
  tokens: readonly TokenSpan[],
  predictions: readonly TokenPrediction[],
  labels: readonly ParsedLabel[],
): Word[] {
  if (predictions.length !== tokens.length) {
    throw new NerDecodeError('prediction count does not match the tokens');
  }
  const out: Word[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const prediction = predictions[i];
    if (!token || !prediction) continue;
    const label = labels[prediction.label];
    if (!label || !Number.isFinite(prediction.score)) {
      throw new NerDecodeError('invalid prediction');
    }
    const previous = out[out.length - 1];
    if (token.continuation && previous) {
      previous.end = token.end;
      previous.punctuation = false;
      continue;
    }
    const value = text.slice(token.start, token.end);
    out.push({
      first: i,
      start: token.start,
      end: token.end,
      label,
      score: prediction.score,
      punctuation: isAllPunctuation(value),
    });
  }
  return out;
}

function trim(text: string, group: Word[]): Word[] {
  let from = 0;
  let to = group.length;
  while (from < to && group[from]?.punctuation) from += 1;
  while (to > from) {
    const last = group[to - 1];
    const before = group[to - 2];
    if (!last?.punctuation) break;
    const keptStop =
      text.slice(last.start, last.end) === '.' &&
      before !== undefined &&
      !before.punctuation &&
      before.end === last.start &&
      before.end - before.start <= 3;
    if (keptStop) break;
    to -= 1;
  }
  return group.slice(from, to);
}

export function decodeEntities(
  text: string,
  tokens: readonly TokenSpan[],
  predictions: readonly TokenPrediction[],
  labels: readonly ParsedLabel[],
): DecodedEntity[] {
  const entities: DecodedEntity[] = [];
  let open: { kind: NerKind; words: Word[] } | null = null;
  const close = (): void => {
    if (!open) return;
    const kept = trim(text, open.words);
    const first = kept[0];
    const last = kept[kept.length - 1];
    if (first && last) {
      const score =
        kept.reduce((sum, word) => sum + word.score, 0) / kept.length;
      entities.push({
        kind: open.kind,
        start: first.start,
        end: last.end,
        score,
        firstToken: first.first,
      });
    }
    open = null;
  };
  for (const word of words(text, tokens, predictions, labels)) {
    const label = word.label;
    if (label.position === 'O') {
      close();
    } else if (label.position === 'I' && open?.kind === label.kind) {
      open.words.push(word);
    } else {
      close();
      open = { kind: label.kind, words: [word] };
    }
  }
  close();
  return entities;
}
