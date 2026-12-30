/**
 * Entry point of the detection module: the rule detector, the phone
 * library and its metadata, and the country packs, built as one ES module
 * that the content script loads after the page has started (see
 * src/content/detection-loader.ts). Keeping it out of the document_start
 * script keeps page start-up fast.
 *
 * Importing this module must stay cheap: nothing heavy runs at the top level.
 * Lookup tables (the phone region index, compiled metadata patterns) are
 * built by warmUp(), in slices.
 */
import type { CountryCode } from '../../shared/country.ts';
import type { Detection, EntityType } from '../../shared/entities.ts';
import { createDraftAnalyzer } from '../draft/analyzer.ts';
import { NER_MAX_BATCH_CHARS } from '../../shared/ner-constants.ts';
import {
  createNerCache,
  type NerBatch,
  type NerCache,
  type NerPriority,
} from './ner/cache.ts';
import { mergeNer, type RuleLabels } from './ner/merge.ts';
import { nerUnits } from './ner/units.ts';
import {
  isShortText,
  keepUnevidencedOrgs,
  needsOrgEvidence,
  ordinaryWordTest,
} from './ner/short-org.ts';
import { isFamilyNameIn } from '../surrogate/words/infer.ts';
import {
  nameWordCandidates,
  type NameWordCandidate,
} from './names/site-parts.ts';
import {
  extendNameSpans,
  joinSurnames,
  personsReadAsOrgs,
} from './names/fix-spans.ts';
import { lookUpName } from '../names/parts.ts';
import { hasOrgWords } from '../surrogate/org.ts';
import type { NerSpan } from './ner/run.ts';
import { normaliseReal } from './normal-form.ts';
import {
  detectDictionaryNames,
  localesFor,
  mergeDictionary,
  mayHaveLowerCaseName,
} from './names/dictionary.ts';
import { createNameLists } from './names/lists.ts';
import { findCarried, mergeCarried, type CarriedValue } from './carried.ts';
import {
  createPublicNames,
  parsePublicNameList,
  type PublicNames,
} from './public-names.ts';
import {
  clearRuleCaches,
  rulesAnalysis,
  warmUpRules,
} from './rules/analysis.ts';
import { GLOBAL_RULES } from './rules/global.ts';
import { COUNTRY_PACKS, enabledPacks } from './rules/packs/index.ts';
import { createCheckpoint, type Checkpoint, type Yielder } from './schedule.ts';
import {
  generateStandIn,
  WORD_TYPES,
  wordListFor,
} from '../surrogate/engine.ts';
import type {
  StandIn,
  StandInEnvironment,
  StandInRequest,
} from '../surrogate/types.ts';
import { checkOwnStandIn, type StandInCheck } from '../surrogate/own.ts';
import { createEmbedCache, type EmbedBatch } from '../concepts/cache.ts';
import {
  anchorTexts,
  conceptDetections,
  indexConcept,
  isMeaningUnit,
  matchUnits,
  type ConceptHit,
} from '../concepts/match.ts';
import type { Concept } from '../concepts/types.ts';
import { localeForRegion, type LocaleId } from '../surrogate/words/locales.ts';
import { createWordStore, type WordLoader } from '../surrogate/words/store.ts';

/** Changes whenever the module's exports change shape. */
export const DETECTION_API_VERSION = 15;

export interface DetectionConfig {
  readonly homeRegions: readonly CountryCode[];
  readonly preferredRegions: readonly CountryCode[];
  readonly entityTypes: ReadonlySet<EntityType>;
  /** Country pack switches from settings; a missing country counts as on. */
  readonly idPacks: Readonly<Partial<Record<CountryCode, boolean>>>;
  /** ADDRESS stand-ins keep the city (settings.keepCity). */
  readonly keepCity: boolean;
  /** Detect private and other local IP addresses (settings.maskPrivateIps). */
  readonly maskPrivateIps: boolean;
  /** NER spans scoring at least this are confirmed (settings.nerThreshold). */
  readonly nerThreshold: number;
  /** Leave well-known public names unmasked (settings.keepPublicNames). */
  readonly keepPublicNames: boolean;
}

/** What the detection module needs from the content script for NER. */
export interface NerAccess {
  /** Runs the model on unit texts (the extension's NER service). */
  readonly batch: NerBatch;
  /** Reads the bundled public-name list (public/lists/public-names.json). */
  readonly loadPublicNames: () => Promise<unknown>;
  /** Reads the bundled common-word list (public/lists/common-words.json). */
  readonly loadCommonWords: () => Promise<unknown>;
  /** Reads the ordinary-word list (public/lists/ordinary-words.json). */
  readonly loadOrdinaryWords: () => Promise<unknown>;
  /** Sentence embeddings for concept masking (FB-1.4). */
  readonly embed?: EmbedBatch;
}

/** The user's concepts found in a text (FB-1.4). */
export interface ConceptsFound {
  /** Sentences to mask (confirmed) or to review (possible). */
  readonly detections: Detection[];
  /**
   * Sentences about a concept the user blocks (the send must stop), with
   * their vault normal form (for the request net's forms).
   */
  readonly blocked: (ConceptHit & { readonly normalised: string })[];
}

/** One replacement the send pipeline made: [start, end) of the original became `text`. */
export interface Rewrite {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

let ruleLabels: RuleLabels | null = null;

/**
 * The rules' context words, and each word of a phrase ("ni" of "ni
 * number"): labels of values ("NI", "CPF", "IBAN"), which the model may read
 * as organisations and which are never names. Built on first use.
 */
function labelsOfRules(): RuleLabels {
  if (ruleLabels !== null) return ruleLabels;
  const phrases = [
    ...GLOBAL_RULES,
    ...COUNTRY_PACKS.flatMap((pack) => pack.rules),
  ].flatMap((rule) => rule.context?.words ?? []);
  ruleLabels = {
    words: new Set(phrases.flatMap((phrase) => [phrase, ...phrase.split(' ')])),
    phrases: [...new Set(phrases.filter((phrase) => phrase.includes(' ')))],
  };
  return ruleLabels;
}

/** Types found with the model's help. */
const NER_TYPES: readonly EntityType[] = ['PERSON', 'ORG', 'ADDRESS'];

/** The parts of a stand-in request that decide its word lists. */
export type WordListRequest = Pick<
  StandInRequest,
  'type' | 'value' | 'country' | 'links'
>;

/** Who waits for a scan: a message request's check, or another write's. */
export type ScanUrgency = 'message' | 'write';

/** Draft analysis with the rules, plus warm-up and cache control. */
export interface DetectionRuntime {
  /** The detections in exactly this text (Send). */
  analyse(text: string): Promise<Detection[]>;
  /** Background pre-pass while the user writes. */
  prepare(text: string): Promise<void>;
  /**
   * The rule detections in this text only (no model): what a draft is known
   * to hold before its NER batch answers. Uncached; rules are fast.
   */
  rules(text: string): Promise<Detection[]>;
  /**
   * The detections in this text, for the request safety net's check of
   * text the site saves (e.g. writing blocks). Its own cache of recent texts,
   * so frequent saves never push the composer's draft out of analyse()'s.
   * `urgency` 'message' (a message request's check) runs the model at a
   * Send's priority, with a cache of its own; 'write' after Sends.
   */
  scan(text: string, urgency: ScanUrgency): Promise<Detection[]>;
  /** Forgets cached results (they hold real values). */
  clear(): void;
  /**
   * The user's concepts in this text (FB-1.4): each sentence matched by
   * keywords and by meaning (`threshold`, the calibrated cosine). Nothing is
   * embedded without concepts. `standIns` (those the chat issued) are left
   * out of the text first: a topic's own stand-in phrase reads like the
   * topic. A sentence that held one is matched by keywords only: its
   * meaning was judged as the user wrote it, before masking, and a name
   * replaced inside it would move its score (the request net's check of
   * the masked message must agree with the send). Remembers each matched sentence's stand-in phrase for
   * standIn(). Rejects when embeddings cannot be had (the Send waiting for
   * them fails closed).
   */
  concepts(
    text: string,
    concepts: readonly Concept[],
    threshold: number,
    standIns?: readonly string[],
    /** False: keywords only (the text's meaning was judged at its send). */
    byMeaning?: boolean,
  ): Promise<ConceptsFound>;
  /**
   * Single capitalised name words outside `detections` that may be a name
   * part the site's vault knows (P8.4; names/site-parts.ts guards).
   * `heldParts`: name parts of persons masked in the chat shown now, which
   * pass the ordinary-word guard (P8.6). Loads the name index and word
   * lists; a list that cannot load rejects.
   */
  siteNameCandidates(
    text: string,
    detections: readonly Detection[],
    heldParts?: readonly string[],
  ): Promise<NameWordCandidate[]>;
  /**
   * Tells the NER cache what the sentences of a masked prompt read like
   * after the pipeline rewrote them, with the model's results for them (the
   * rewritten values left out: they are stand-ins). The request safety net's
   * check of the message then needs no second model run.
   */
  rememberRewrite(original: string, rewrites: readonly Rewrite[]): void;
  /**
   * `detections` of `text` with the values masked earlier in the page
   * added (carry-over, see core/detect/carried.ts): public names are left
   * to each chat's own decision, single words are guarded against common
   * words.
   */
  carried(
    text: string,
    values: readonly CarriedValue[],
    detections: readonly Detection[],
  ): Promise<Detection[]>;
  /**
   * For each value: true when it is a public name on the list (masked in
   * one chat because of its context, so each chat decides it again).
   */
  publicValues(values: readonly CarriedValue[]): Promise<boolean[]>;
  /** clear(), for good. */
  dispose(): void;
  /** Builds lookup tables and compiles patterns, yielding at the checkpoint. */
  warmUp(checkpoint: Checkpoint): Promise<void>;
  /**
   * Applies new settings to later analyses. Cached results (made with the
   * old settings) are dropped; an analysis already running finishes with the
   * settings it started with.
   */
  configure(config: DetectionConfig): void;
  /** The vault normal form of a detected value (sent with it to the vault). */
  normalise(detection: Detection): string;
  /**
   * Loads the word lists stand-ins for these requests draw from (PERSON,
   * ORG, ADDRESS, EMAIL); rejects when a file cannot be loaded.
   */
  loadWords(requests: readonly WordListRequest[]): Promise<void>;
  /**
   * The stand-in engine: the stand-in for a value, its seed (from the
   * vault) and an attempt number; null when this attempt has none. Throws
   * for a type without a generator, or when its word lists are not loaded.
   */
  standIn(
    request: StandInRequest,
    seed: Uint8Array,
    attempt: number,
  ): StandIn | null;
  /**
   * Whether a stand-in the user chose for a value is safe to use (FB-3,
   * surrogate/own.ts); collisions with values in use are the caller's.
   */
  checkOwnStandIn(
    request: Pick<
      StandInRequest,
      'type' | 'subtype' | 'country' | 'value' | 'normalised'
    >,
    standIn: string,
  ): StandInCheck;
}

/**
 * Texts whose scan results are kept: the paragraphs of a long saved
 * document (src/core/net/write-check.ts) with room to spare.
 */
const SCAN_CACHE_SIZE = 256;

/** Locales of the home regions, then of the other preferred regions. */
function preferredLocales(config: DetectionConfig): LocaleId[] {
  const out = new Set<LocaleId>();
  for (const region of [...config.homeRegions, ...config.preferredRegions]) {
    const locale = localeForRegion(region);
    if (locale !== undefined) out.add(locale.id);
  }
  return [...out];
}

function noWordLists(): Promise<never> {
  return Promise.reject(new Error('no word loader'));
}

/**
 * `loadWord` reads a bundled word-list file (the content script fetches it
 * from the extension package); without one, stand-ins needing word lists
 * cannot be made.
 */
export function createDetection(
  config: DetectionConfig,
  yielder: Yielder,
  loadWord: WordLoader = noWordLists,
  ner: NerAccess | null = null,
): DetectionRuntime {
  const nerCache: NerCache | null =
    ner === null
      ? null
      : createNerCache(ner.batch, { maxBatchChars: NER_MAX_BATCH_CHARS });
  let publicNames: Promise<PublicNames | null> | null = null;
  let commonWords: Promise<WordsByLanguage | null> | null = null;
  let ordinaryWords: Promise<WordsByLanguage | null> | null = null;
  /**
   * The common-word lists, loaded once. If they cannot be read, single-word
   * carried values are guarded by case and length only (masking more, the
   * safe side), and the next use tries again.
   */
  const commonWordLists = (): Promise<WordsByLanguage | null> => {
    if (ner === null) return Promise.resolve(null);
    if (commonWords !== null) return commonWords;
    const loading = ner.loadCommonWords().then(parseCommonWords);
    const guarded = loading.catch(() => {
      if (commonWords === guarded) commonWords = null;
      return null;
    });
    commonWords = guarded;
    return guarded;
  };
  /**
   * The ordinary-word lists (SCOWL), loaded once by the short-text rule. If
   * they cannot be read, no word is ordinary (organisations need less
   * evidence there, the safe side), and the next use tries again.
   */
  const ordinaryWordLists = (): Promise<WordsByLanguage | null> => {
    if (ner === null) return Promise.resolve(null);
    if (ordinaryWords !== null) return ordinaryWords;
    const loading = ner.loadOrdinaryWords().then(parseCommonWords);
    const guarded = loading.catch(() => {
      if (ordinaryWords === guarded) ordinaryWords = null;
      return null;
    });
    ordinaryWords = guarded;
    return guarded;
  };
  /**
   * The public-name list, loaded once. If it cannot be read, no name counts
   * as public (everything is masked, the safe side) and the next analysis
   * tries again.
   */
  const publicNameList = (): Promise<PublicNames | null> => {
    if (ner === null) return Promise.resolve(null);
    if (publicNames !== null) return publicNames;
    const loading: Promise<PublicNames | null> = ner
      .loadPublicNames()
      .then((value) =>
        createPublicNames(
          parsePublicNameList(value),
          createCheckpoint(yielder),
        ),
      );
    publicNames = loading.catch(() => {
      if (publicNames === guarded) publicNames = null;
      return null;
    });
    const guarded = publicNames;
    return guarded;
  };
  const words = createWordStore(loadWord, () => createCheckpoint(yielder));
  /**
   * Names from the lists the model missed (core/detect/names). The lists a
   * text needs are loaded first; a list that cannot load rejects, so the
   * Send or write check fails closed.
   */
  const dictionaryNames = async (
    text: string,
    rules: readonly Detection[],
    taken: readonly Detection[],
  ): Promise<Detection[]> => {
    const locales = localesFor(text);
    const lowerCase = mayHaveLowerCaseName(text, rules);
    if (locales.length === 0 && !lowerCase) return [];
    await words.loadLocales(locales);
    if (lowerCase) await words.loadIndex();
    const lists = lowerCase ? await commonWordLists() : null;
    const common = new Set(lists?.en ?? []);
    for (const language of commonWordLanguages(preferredLocales(current))) {
      for (const word of lists?.[language] ?? []) common.add(word);
    }
    return detectDictionaryNames(
      text,
      createNameLists(words, (word) => common.has(word)),
      rules,
      taken,
    );
  };
  let current = config;
  const embeddings =
    ner?.embed === undefined ? null : createEmbedCache(ner.embed);
  /** Stand-in phrases of the sentences concepts matched, by normal form. */
  const conceptPhrases = new Map<string, string>();
  const PHRASES_KEPT = 500;
  const env = (): StandInEnvironment => ({
    words,
    preferredLocales: preferredLocales(current),
    keepCity: current.keepCity,
    conceptPhrase: (normalised) => conceptPhrases.get(normalised),
  });
  /**
   * The model's names repaired (names/fix-spans.ts, P8.4): a given and a
   * family name read as an organisation becomes a person, and a person's
   * span grows over neighbouring name words it missed.
   */
  const fixNameSpans = async (
    text: string,
    detections: Detection[],
    settings: DetectionConfig,
  ): Promise<Detection[]> => {
    const relevant = detections.some(
      (found) =>
        (found.type === 'ORG' && found.source === 'ner') ||
        (found.type === 'PERSON' &&
          (found.source === 'ner' || found.source === 'dictionary')),
    );
    if (!settings.entityTypes.has('PERSON') || !relevant) return detections;
    const index = await words.loadIndex();
    const lists = await commonWordLists();
    const ordinary = await ordinaryWordLists();
    const common = new Set([...(ordinary?.en ?? []), ...(lists?.en ?? [])]);
    for (const language of commonWordLanguages(preferredLocales(settings))) {
      for (const word of ordinary?.[language] ?? []) common.add(word);
      for (const word of lists?.[language] ?? []) common.add(word);
    }
    const names = {
      isGiven: (word: string) => lookUpName(index, word).given !== 0,
      isFamily: (word: string) => lookUpName(index, word).family !== 0,
      isOrdinary: (word: string) => common.has(word),
    };
    // Read for classifying only (whatever keepPublicNames says): a listed
    // organisation named after people stays an organisation.
    const publicList = await publicNameList();
    const orgs = {
      hasOrgWords: (value: string) => hasOrgWords(value, index),
      // Without the list (it could not load), such names read as persons
      // (masked either way).
      isPublicOrg: (value: string) =>
        publicList?.isPublic('ORG', value) ?? false,
    };
    const persons = personsReadAsOrgs(
      text,
      joinSurnames(text, detections, names, orgs),
      names,
      orgs,
    );
    return extendNameSpans(text, persons, names);
  };
  /**
   * Short saved texts (titles, renames): a model-only organisation needs
   * evidence (ner/short-org.ts). The lists load only when one is found; if
   * the common words cannot load, no word counts as common (the safe side).
   */
  const shortTextOrgs = async (
    text: string,
    detections: Detection[],
  ): Promise<Detection[]> => {
    if (!isShortText(text) || !detections.some(needsOrgEvidence)) {
      return detections;
    }
    const index = await words.loadIndex();
    const lists = await commonWordLists();
    const ordinary = await ordinaryWordLists();
    const common = new Set([...(ordinary?.en ?? []), ...(lists?.en ?? [])]);
    for (const language of commonWordLanguages(preferredLocales(current))) {
      for (const word of ordinary?.[language] ?? []) common.add(word);
      for (const word of lists?.[language] ?? []) common.add(word);
    }
    return keepUnevidencedOrgs(text, detections, {
      hasOrgWords: (value) => hasOrgWords(value, index),
      // A surname of the writer's locales is never ordinary (Smith,
      // Hall); one only other countries use is (Rota, an Italian surname,
      // is an ordinary English word).
      isCommonWord: ordinaryWordTest(common, (word) =>
        isFamilyNameIn(index, word, preferredLocales(current)),
      ),
    });
  };
  /**
   * `urgent`: the NER priority of runs something waits for; `shortTexts`:
   * the short-text organisation rule (the write check only).
   */
  const analysisFor = (
    settings: DetectionConfig,
    urgent: NerPriority,
    shortTexts: boolean,
  ) => {
    const rules = rulesAnalysis({
      homeRegions: settings.homeRegions,
      preferredRegions: settings.preferredRegions,
      entityTypes: settings.entityTypes,
      packs: enabledPacks(COUNTRY_PACKS, settings.idPacks),
      maskPrivateIps: settings.maskPrivateIps,
    });
    const usesNer = NER_TYPES.some((type) => settings.entityTypes.has(type));
    return async (
      text: string,
      checkpoint: Checkpoint,
      need: boolean,
    ): Promise<Detection[]> => {
      const found = await rules(text, checkpoint, need);
      if (nerCache === null || !usesNer) return found;
      // Any NER failure rejects: a Send or a write check then fails closed.
      const spans = await nerCache.spans(text, need ? urgent : 'draft');
      const names =
        settings.keepPublicNames &&
        spans.some(
          (span) => span.kind === 'person' || span.kind === 'organisation',
        )
          ? await publicNameList()
          : null;
      const merged = mergeNer(text, found, spans, {
        threshold: settings.nerThreshold,
        entityTypes: settings.entityTypes,
        publicNames: names,
        labels: labelsOfRules(),
      });
      const named = settings.entityTypes.has('PERSON')
        ? mergeDictionary(
            text,
            merged,
            await dictionaryNames(text, found, merged),
          )
        : merged;
      const fixed = await fixNameSpans(text, named, settings);
      return shortTexts ? shortTextOrgs(text, fixed) : fixed;
    };
  };
  const analyzerFor = (
    settings: DetectionConfig,
    urgent: NerPriority,
    cacheSize?: number,
    shortTexts = false,
  ) =>
    createDraftAnalyzer({
      analyse: analysisFor(settings, urgent, shortTexts),
      yielder,
      onClear: () => {
        clearRuleCaches();
        nerCache?.clear();
      },
      onJoin: (text) => {
        nerCache?.need(text);
      },
      ...(cacheSize === undefined ? {} : { cacheSize }),
    });
  /** The rules alone under the current settings (rebuilt on configure). */
  const rulesFor = (settings: DetectionConfig) =>
    rulesAnalysis({
      homeRegions: settings.homeRegions,
      preferredRegions: settings.preferredRegions,
      entityTypes: settings.entityTypes,
      packs: enabledPacks(COUNTRY_PACKS, settings.idPacks),
      maskPrivateIps: settings.maskPrivateIps,
    });
  let rulesOnly = rulesFor(config);
  let analyzer = analyzerFor(config, 'send');
  let scanner = analyzerFor(config, 'write', SCAN_CACHE_SIZE, true);
  // Message checks have their own cache, so one never joins a run started
  // at a write's priority.
  let messageScanner = analyzerFor(config, 'send', SCAN_CACHE_SIZE);
  return {
    analyse: (text) => analyzer.analyse(text),
    prepare: (text) => analyzer.prepare(text),
    rules: (text) => rulesOnly(text, createCheckpoint(yielder), false),
    scan: (text, urgency) =>
      urgency === 'message'
        ? messageScanner.analyse(text)
        : scanner.analyse(text),
    concepts: async (
      text,
      concepts,
      threshold,
      standIns = [],
      byMeaningAtAll = true,
    ) => {
      if (concepts.length === 0) return { detections: [], blocked: [] };
      const blanked = withoutStandIns(text, standIns);
      // Units that held a stand-in: keywords only (see above).
      const units = nerUnits(blanked);
      const rewritten = (unit: { start: number; end: number }): boolean =>
        blanked.slice(unit.start, unit.end) !==
        text.slice(unit.start, unit.end);
      const byMeaning = (unit: { start: number; end: number; text: string }) =>
        byMeaningAtAll && !rewritten(unit) && isMeaningUnit(unit.text);
      const meaning = units.filter(byMeaning);
      const anchorsOf = concepts.map(anchorTexts);
      const wanted = [...anchorsOf.flat(), ...meaning.map((u) => u.text)];
      if (wanted.length > 0 && embeddings === null) {
        throw new Error('no embedding model');
      }
      const vectors =
        embeddings === null || wanted.length === 0
          ? []
          : await embeddings.vectors(wanted);
      const byText = new Map<string, Float32Array>();
      for (const [i, value] of wanted.entries()) {
        const vector = vectors[i];
        if (vector !== undefined) byText.set(value, vector);
      }
      const index = concepts.map((concept, i) =>
        indexConcept(
          concept,
          (anchorsOf[i] ?? []).flatMap((anchor) => {
            const vector = byText.get(anchor);
            return vector === undefined ? [] : [vector];
          }),
        ),
      );
      const hits = matchUnits(
        units,
        units.map((unit) =>
          byMeaning(unit) ? (byText.get(unit.text) ?? null) : null,
        ),
        index,
        threshold,
      );
      const detections = conceptDetections(hits);
      for (const detection of detections) {
        const concept = concepts.find((c) => c.id === detection.concept);
        if (concept === undefined) continue;
        const key = normaliseReal('CONCEPT', null, null, detection.value);
        conceptPhrases.delete(key);
        conceptPhrases.set(key, concept.standIn);
      }
      while (conceptPhrases.size > PHRASES_KEPT) {
        const oldest = conceptPhrases.keys().next();
        if (oldest.done === true) break;
        conceptPhrases.delete(oldest.value);
      }
      return {
        detections,
        blocked: hits
          .filter((hit) => hit.action === 'block')
          .map((hit) => ({
            ...hit,
            normalised: normaliseReal('CONCEPT', null, null, hit.text),
          })),
      };
    },
    clear: () => {
      embeddings?.clear();
      conceptPhrases.clear();
      analyzer.clear();
      scanner.clear();
      messageScanner.clear();
    },
    siteNameCandidates: async (text, detections, heldParts = []) => {
      // Cheap first test: no capitalised word, nothing to load.
      if (!/\p{Lu}\p{Ll}{2}/u.test(text)) return [];
      const held = new Set(heldParts.map((part) => part.toLowerCase()));
      const index = await words.loadIndex();
      const lists = await commonWordLists();
      const ordinary = await ordinaryWordLists();
      const common = new Set([...(ordinary?.en ?? []), ...(lists?.en ?? [])]);
      for (const language of commonWordLanguages(preferredLocales(current))) {
        for (const word of ordinary?.[language] ?? []) common.add(word);
        for (const word of lists?.[language] ?? []) common.add(word);
      }
      return nameWordCandidates(text, detections, {
        isName: (word) => {
          const hit = lookUpName(index, word);
          return hit.given !== 0 || hit.family !== 0;
        },
        isOrdinary: (word) => common.has(word),
        isHeldHere: (word) => held.has(word),
      });
    },
    rememberRewrite: (original, rewrites) => {
      if (nerCache !== null) rememberRewrite(nerCache, original, rewrites);
    },
    publicValues: async (values) => {
      const names = await publicNameList();
      return values.map(
        (value) =>
          names !== null &&
          (value.type === 'PERSON' || value.type === 'ORG') &&
          names.isPublic(value.type, value.real),
      );
    },
    carried: async (text, values, detections) => {
      if (values.length === 0) return [...detections];
      const settings = current;
      const isPublic =
        settings.keepPublicNames &&
        values.some((value) => value.type === 'PERSON' || value.type === 'ORG')
          ? await publicNameList()
          : null;
      const kept = values.filter(
        (value) =>
          settings.entityTypes.has(value.type) &&
          !(
            isPublic !== null &&
            (value.type === 'PERSON' || value.type === 'ORG') &&
            isPublic.isPublic(value.type, value.real)
          ),
      );
      const needsWords = kept.some((value) => !/\s/u.test(value.real.trim()));
      const lists = needsWords ? await commonWordLists() : null;
      // Values from other chats are also kept out where they are ordinary
      // words (P8.6: "Mark the date"), as single name parts are. A list
      // that cannot load adds no words (more is carried).
      const fromElsewhere = kept.some(
        (value) => value.here !== true && !/\s/u.test(value.real.trim()),
      );
      const ordinary = fromElsewhere ? await ordinaryWordLists() : null;
      const languages = commonWordLanguages(preferredLocales(settings));
      const words = new Set(
        lists === null
          ? []
          : languages.flatMap((language) => lists[language] ?? []),
      );
      const ordinaryWords = new Set(
        ordinary === null
          ? []
          : languages.flatMap((language) => ordinary[language] ?? []),
      );
      return mergeCarried(
        detections,
        findCarried(text, kept, {
          isCommonWord: (word) => words.has(word),
          isOrdinaryWord: (word) => ordinaryWords.has(word),
        }),
      );
    },
    dispose: () => {
      analyzer.dispose();
      scanner.dispose();
      messageScanner.dispose();
    },
    warmUp: (checkpoint) => warmUpRules(checkpoint),
    normalise: (detection) =>
      normaliseReal(
        detection.type,
        detection.subtype,
        detection.country,
        detection.value,
      ),
    loadWords: async (requests) => {
      const needed = requests.filter((request) => WORD_TYPES.has(request.type));
      if (needed.length === 0) return;
      await words.loadIndex();
      const environment = env();
      const locales = needed.flatMap((request) => {
        const locale = wordListFor(request, environment);
        return locale === null ? [] : [locale];
      });
      await words.loadLocales(locales);
    },
    standIn: (request, seed, attempt) =>
      generateStandIn(request, seed, attempt, env()),
    checkOwnStandIn: (request, standIn) => checkOwnStandIn(request, standIn),
    configure: (next) => {
      current = next;
      rulesOnly = rulesFor(next);
      const previous = analyzer;
      const previousScanner = scanner;
      const previousMessageScanner = messageScanner;
      analyzer = analyzerFor(next, 'send');
      scanner = analyzerFor(next, 'write', SCAN_CACHE_SIZE, true);
      messageScanner = analyzerFor(next, 'send', SCAN_CACHE_SIZE);
      previous.clear();
      previousScanner.clear();
      previousMessageScanner.clear();
    },
  };
}

/**
 * `text` with every occurrence of the stand-ins blanked (spaces, so offsets
 * stay): what is left is the user's own text.
 */
export function withoutStandIns(
  text: string,
  standIns: readonly string[],
): string {
  let out = text;
  for (const standIn of standIns) {
    if (standIn === '') continue;
    let from = 0;
    for (;;) {
      const at = out.indexOf(standIn, from);
      if (at === -1) break;
      out =
        out.slice(0, at) +
        ' '.repeat(standIn.length) +
        out.slice(at + standIn.length);
      from = at + standIn.length;
    }
  }
  return out;
}

/**
 * Records, for each sentence of `original` whose model result is cached, the
 * same result for the sentence as rewritten: spans after a rewrite move by
 * the length it changed, spans touching a rewrite are left out (the value
 * there is a stand-in now). A rewrite crossing a sentence's edge leaves that
 * sentence out; its rewritten form simply runs the model when checked.
 */
function rememberRewrite(
  cache: NerCache,
  original: string,
  rewrites: readonly Rewrite[],
): void {
  const sorted = [...rewrites].sort((a, b) => a.start - b.start);
  for (const unit of nerUnits(original)) {
    const spans = cache.cached(unit.text);
    if (spans === undefined) continue;
    const inside = sorted.filter(
      (rewrite) => rewrite.start < unit.end && rewrite.end > unit.start,
    );
    if (inside.length === 0) continue;
    if (inside.some((r) => r.start < unit.start || r.end > unit.end)) continue;
    let text = '';
    let cursor = unit.start;
    for (const rewrite of inside) {
      text += original.slice(cursor, rewrite.start) + rewrite.text;
      cursor = rewrite.end;
    }
    text += original.slice(cursor, unit.end);
    /** A unit offset in the rewritten unit. */
    const shift = (at: number): number => {
      let delta = 0;
      for (const rewrite of inside) {
        if (rewrite.end - unit.start <= at) {
          delta += rewrite.text.length - (rewrite.end - rewrite.start);
        }
      }
      return at + delta;
    };
    const moved: NerSpan[] = [];
    for (const span of spans) {
      const start = span.start + unit.start;
      const end = span.end + unit.start;
      if (inside.some((r) => r.start < end && start < r.end)) continue;
      moved.push({ ...span, start: shift(span.start), end: shift(span.end) });
    }
    // Keyed exactly as nerUnits() cuts the rewritten text.
    const units = nerUnits(text);
    const [rewritten] = units;
    if (rewritten === undefined || units.length !== 1) continue;
    cache.remember(
      rewritten.text,
      moved.map((span) => ({
        ...span,
        start: span.start - rewritten.start,
        end: span.end - rewritten.start,
      })),
    );
  }
}

/** The common-word lists' languages for the locales in use (English always). */
function commonWordLanguages(locales: readonly string[]): string[] {
  const out = new Set(['en']);
  for (const locale of locales) {
    if (locale === 'pt_BR' || locale === 'id_ID') out.add(locale);
    else if (locale.startsWith('de')) out.add('de');
    else if (locale.startsWith('fr')) out.add('fr');
  }
  return [...out];
}

/** Word lists by language. */
type WordsByLanguage = Readonly<Record<string, readonly string[]>>;

function parseWordsByLanguage(
  value: unknown,
): Readonly<Record<string, readonly string[]>> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('malformed common-word list');
  }
  const out: Record<string, readonly string[]> = {};
  for (const [language, list] of Object.entries(value)) {
    if (
      !Array.isArray(list) ||
      !list.every((word) => typeof word === 'string')
    ) {
      throw new Error('malformed common-word list');
    }
    out[language] = list.filter(
      (word): word is string => typeof word === 'string',
    );
  }
  return out;
}

/**
 * A word-list file (version 1, `words` by language): the common words
 * (Faker; carry-over and the name lists) and the ordinary words (SCOWL; the
 * short-text organisation rule only).
 */
function parseCommonWords(value: unknown): WordsByLanguage {
  if (
    typeof value !== 'object' ||
    value === null ||
    Reflect.get(value, 'version') !== 1
  ) {
    throw new Error('malformed common-word list');
  }
  return parseWordsByLanguage(Reflect.get(value, 'words'));
}
