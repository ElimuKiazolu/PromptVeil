/**
 * Splits a tokenized text into model windows (TR-N4).
 *
 * The model reads at most 512 tokens. Each window has a core of whole
 * sentences (at most `maxCoreTokens`) and context on both sides taken from
 * the neighbouring sentence (at most `contextTokens` each side), so a name at
 * the edge of a core still has words around it. An entity belongs to the
 * window whose core holds its first token, so every entity is found once.
 *
 * A sentence longer than a core is cut at word starts; its parts take their
 * context from each other, which gives them `contextTokens` of overlap.
 * Windows never start or end inside a word (a "##" piece).
 */
import type { TokenSpan } from './align.ts';

export interface NerWindow {
  /** Token indexes [start, end) fed to the model. */
  readonly start: number;
  readonly end: number;
  /** Token indexes [coreStart, coreEnd) this window owns. */
  readonly coreStart: number;
  readonly coreEnd: number;
}

export interface WindowOptions {
  readonly maxCoreTokens: number;
  readonly contextTokens: number;
}

/** 256 + 2 × 64 + [CLS] + [SEP] = 386 tokens, well under the model's 512. */
export const DEFAULT_WINDOW_OPTIONS: WindowOptions = {
  maxCoreTokens: 256,
  contextTokens: 64,
};

interface Unit {
  start: number;
  end: number;
}

/** Token index ranges of the sentences (a token belongs where it starts). */
function sentenceUnits(
  tokens: readonly TokenSpan[],
  boundaries: readonly number[],
): Unit[] {
  const units: Unit[] = [];
  let b = 0;
  let start = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    let crossed = false;
    while (
      b < boundaries.length &&
      (boundaries[b] ?? Infinity) <= token.start
    ) {
      b += 1;
      crossed = true;
    }
    // A boundary inside a word is ignored (it cannot happen for real
    // boundaries, which sit at whitespace).
    if (crossed && i > start && !token.continuation) {
      units.push({ start, end: i });
      start = i;
    }
  }
  if (tokens.length > start) units.push({ start, end: tokens.length });
  return units;
}

function isWordStart(tokens: readonly TokenSpan[], index: number): boolean {
  return index >= tokens.length || !(tokens[index]?.continuation ?? false);
}

/** Cuts units longer than `max` tokens at word starts. */
function splitLong(
  tokens: readonly TokenSpan[],
  units: Unit[],
  max: number,
): Unit[] {
  const out: Unit[] = [];
  for (const unit of units) {
    let start = unit.start;
    while (unit.end - start > max) {
      let cut = start + max;
      while (cut > start + 1 && !isWordStart(tokens, cut)) cut -= 1;
      if (cut === start + 1 && !isWordStart(tokens, cut)) cut = start + max;
      out.push({ start, end: cut });
      start = cut;
    }
    out.push({ start, end: unit.end });
  }
  return out;
}

export function planWindows(
  tokens: readonly TokenSpan[],
  boundaries: readonly number[],
  options: WindowOptions = DEFAULT_WINDOW_OPTIONS,
): NerWindow[] {
  if (options.maxCoreTokens < 1 || options.contextTokens < 0) {
    throw new RangeError('invalid NER window options');
  }
  const units = splitLong(
    tokens,
    sentenceUnits(tokens, boundaries),
    options.maxCoreTokens,
  );
  const cores: { start: number; end: number; first: number; last: number }[] =
    [];
  for (let u = 0; u < units.length; u += 1) {
    const unit = units[u];
    if (!unit) continue;
    const current = cores[cores.length - 1];
    if (current && unit.end - current.start <= options.maxCoreTokens) {
      current.end = unit.end;
      current.last = u;
    } else {
      cores.push({ start: unit.start, end: unit.end, first: u, last: u });
    }
  }
  return cores.map((core) => {
    const before = units[core.first - 1];
    const after = units[core.last + 1];
    let start = before
      ? Math.max(core.start - options.contextTokens, before.start)
      : core.start;
    while (start < core.start && !isWordStart(tokens, start)) start += 1;
    let end = after
      ? Math.min(core.end + options.contextTokens, after.end)
      : core.end;
    while (end > core.end && !isWordStart(tokens, end)) end -= 1;
    return { start, end, coreStart: core.start, coreEnd: core.end };
  });
}
