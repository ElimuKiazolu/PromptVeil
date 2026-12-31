import type { EntitySubtype, EntityType } from '../../shared/entities.ts';
import type { DateOrder } from '../dates/writing.ts';

/**
 * How a stand-in must be delimited in text for a match to count.
 * - 'email': not glued to further local-part or domain characters, so
 *   "xstandin.1@example.net.au" does not contain "standin.1@example.net".
 * - 'word': not glued to further letters, digits or underscores.
 * - 'name': like 'word', and written exactly as the stand-in (or in
 *   capitals): a single part of a person's name ("Hughes"), which in other
 *   case ("will", "rose") is usually an ordinary word.
 * - 'exact': like 'word', and written exactly as the stand-in: a value whose
 *   case is part of it (a Base58 address in another case is another,
 *   invalid address).
 * - 'derived': like 'word', for a name a reply derives from an email
 *   stand-in's local part ("hale" in kai_hale@… shown as "Hale"): written
 *   capitalised or in capitals (in lower case it is an ordinary word); the
 *   real piece comes back in the same case.
 * - 'joined': a whole person's name with its parts joined by "-", "_" or
 *   nothing ("shania-heller" in a file name), not glued to letters or
 *   digits; each part in lower case, in capitals or as the stand-in's part
 *   (see `joined`); each real part comes back in its part's case.
 */
export type BoundaryRule =
  'email' | 'word' | 'name' | 'exact' | 'derived' | 'joined';

/** One stand-in shown to the chatbot and the real value it replaced. */
export interface StandInMapping {
  readonly standIn: string;
  readonly real: string;
  readonly boundary: BoundaryRule;
  /**
   * Compact forms of the real value the request safety net looks for (see
   * src/core/net/forms.ts); when absent, the compact form of `real`.
   */
  readonly netForms?: readonly string[];
  /**
   * Other writings of the stand-in that restore too (TR-X2), see
   * variants.ts. Without it, only the stand-in as shown (any case) restores.
   */
  readonly variants?: StandInVariants;
  /**
   * The value's type, for notices that name what a blocked request carried
   * and for the case of a whole name restored in lower case or capitals.
   */
  readonly entity?: EntityType;
  /** The value's format and normal form (the user's per-type policies). */
  readonly subtype?: EntitySubtype | null;
  readonly normalised?: string;
  /** For boundary 'joined': the name's parts on both sides and the joiner. */
  readonly joined?: JoinedName;
}

/** A name written as one word: its parts and what joins them. */
export interface JoinedName {
  readonly standIn: readonly string[];
  readonly real: readonly string[];
  readonly joiner: string;
}

/**
 * How else a stand-in may come back in a reply.
 * - 'layout' (cards, bank accounts, national IDs): the same letters and
 *   digits with other separators, spacing or case; the real value comes back
 *   in that layout. For cards also a mention of the last four digits next to
 *   card words, when no other card stand-in ends in them.
 * - 'phone': the national significant number with any national or
 *   international prefix (or none) and any grouping; the real number comes
 *   back with the prefix and grouping the reply used.
 * - 'date' (dates of birth): the stand-in date written in any supported
 *   format; a numeric date is read in the stand-in's order unless its
 *   numbers allow only one date. The real date comes back written the way
 *   the reply wrote it.
 */
export type StandInVariants =
  | { readonly kind: 'layout'; readonly card: boolean }
  | {
      readonly kind: 'phone';
      readonly callingCode: string;
      /** National significant numbers, digits only, of equal length. */
      readonly standInNumber: string;
      readonly realNumber: string;
    }
  | {
      readonly kind: 'date';
      readonly order: DateOrder;
      /** ISO 8601 dates. */
      readonly standInDate: string;
      readonly realDate: string;
    };

/**
 * The mappings of the current conversation. `version` changes whenever the
 * mappings change, so callers can rebuild matchers only when needed.
 */
export interface StandInSource {
  readonly version: number;
  mappings(): readonly StandInMapping[];
  /**
   * Calls `listener` after every change (e.g. mappings loaded from the vault
   * or dropped), including changes no page update would reveal. Returns the
   * removal.
   */
  subscribe(listener: () => void): () => void;
}

/** A stand-in found in text, as [start, end) UTF-16 offsets. */
export interface Replacement {
  readonly start: number;
  readonly end: number;
  /** The stand-in as written in the text. */
  readonly standIn: string;
  readonly real: string;
  /**
   * The stand-in as issued (a card's whole number for its last four, a
   * phone in its stored layout), so one value written several ways counts
   * once.
   */
  readonly issued?: string;
  /** The value's type; a part of a person's name is PERSON. */
  readonly entity?: EntityType | null;
}

export interface RestoreMatcher {
  /**
   * Non-overlapping stand-ins in `text`, left to right. `edges`: offsets
   * where the text of one element ends and that of another (not its
   * ancestor or descendant) begins, e.g. a label span and a file-name span
   * next to it ("Updated memory" | "kai-hale.md"); letters touching across
   * such an edge do not glue a stand-in to its neighbour.
   */
  find(text: string, edges?: ReadonlySet<number>): Replacement[];
  /**
   * Occurrences of any stand-in, ignoring boundaries. Used by the leak check
   * to count stand-in text still visible, including fused forms.
   */
  countOccurrences(text: string): number;
  /**
   * Why stand-ins counted by countOccurrences (as shown, not variants) are
   * not restored by find: for the leak diagnostic of development builds.
   */
  explainLeaks(text: string, edges?: ReadonlySet<number>): LeakNote[];
}

/** A counted stand-in find does not restore, and why (codes only). */
export interface LeakNote {
  readonly start: number;
  readonly end: number;
  readonly boundary: BoundaryRule;
  readonly entity: EntityType | null;
  /**
   * 'glued': letters or digits (or the rule's characters) touch it;
   * 'case': written in a case its rule does not restore; 'overlap': inside
   * or across another match find chose.
   */
  readonly why: 'glued' | 'case' | 'overlap';
}
