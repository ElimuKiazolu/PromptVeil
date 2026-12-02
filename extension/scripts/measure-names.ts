/**
 * Hybrid name detection (P7.4): what the name lists add to the model for
 * names in Chinese, Japanese, Korean, Arabic, Russian and Turkish, and for
 * lower-case names, and what they find where there is no name.
 *
 * 1. Recall: fictional prompts in each language (native templates, with and
 *    without a cue such as 先生, さん, 씨, السيد, Bey, "my colleague"), names
 *    drawn (seeded) from the stand-in word lists. Before = the shipped model
 *    alone at the masking threshold; after = the model with the dictionary
 *    merged as the extension merges it (core/detect/names). Exact span and
 *    overlap; "masked" counts confirmed spans only ("possible" spans are not
 *    masked until Review, P9, and are listed separately).
 * 2. False positives of the dictionary alone: CoNLL-2003 English test as
 *    written and lower-cased (local copy, research use: spans over no real
 *    person), and Tatoeba sentences (ml/calibration/fetch_tatoeba.py; CC BY
 *    2.0 FR; evaluation only, never committed): spans found per 1,000
 *    sentences (an upper bound: Tatoeba sentences do mention people).
 *
 * The model's spans are taken as the extension's merge leaves them for
 * PERSON (rules, the label-word filter and public names are not involved in
 * these prompts). Writes ml/calibration/names-results.json and .md
 * (aggregates and fictional examples; Tatoeba spans are printed for review
 * on this machine only).
 *
 * Usage: node scripts/measure-names.ts [--conll <folder with test.txt>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  detectDictionaryNames,
  mergeDictionary,
  type NameLists,
} from '../src/core/detect/names/dictionary.ts';
import { createNameLists } from '../src/core/detect/names/lists.ts';
import { createWordStore } from '../src/core/surrogate/words/store.ts';
import type { Detection } from '../src/shared/entities.ts';
import { NER_CONFIDENCE_THRESHOLD } from '../src/core/detect/ner/labels.ts';
import {
  conllExamples,
  loadModel,
  predict,
  seeded,
  type Predicted,
} from './ner-eval.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const OUT = at('../../ml/calibration/');
const TATOEBA = at('../../ml/calibration/tatoeba/');
const PER_TEMPLATE = 20;
const THRESHOLD = NER_CONFIDENCE_THRESHOLD;

// --------------------------------------------------------------- lists

const words = createWordStore((name) =>
  Promise.resolve(
    JSON.parse(readFileSync(at(`../public/data/${name}.json`), 'utf8')),
  ),
);
await words.loadIndex();
await words.loadLocales(['zh_CN', 'ja', 'ko', 'ar', 'ru', 'tr']);
const common = JSON.parse(
  readFileSync(at('../public/lists/common-words.json'), 'utf8'),
) as { words: Record<string, string[]> };
const commonEn = new Set(common.words.en ?? []);
const lists: NameLists = createNameLists(words, (word) => commonEn.has(word));

// ----------------------------------------------------------- templates

interface Sample {
  readonly set: string;
  readonly cue: boolean;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Group {
  readonly set: string;
  readonly locale: string;
  readonly cue: readonly string[];
  readonly none: readonly string[];
  /** How a person's name is written: family first without a space, etc. */
  readonly name: (given: string, family: string) => string;
  /** Lower-case names from Latin-script locales. */
  readonly lower?: boolean;
}

const LATIN = [
  'en_US',
  'en_GB',
  'en_IN',
  'en_NG',
  'de',
  'fr',
  'es',
  'it',
  'pt_BR',
  'nl',
  'pl',
  'sv',
];
await words.loadLocales(LATIN);

const GROUPS: readonly Group[] = [
  {
    set: 'Chinese',
    locale: 'zh_CN',
    cue: [
      '请把合同发给{P}先生。',
      '我叫{P}，是新来的会计。',
      '{P}老师明天上课。',
    ],
    none: ['{P}在会议上提出了预算问题。', '昨天{P}给我打了电话。'],
    name: (g, f) => f + g,
  },
  {
    set: 'Japanese',
    locale: 'ja',
    cue: [
      '{P}さん、資料を送ってください。',
      '{P}様にご連絡ください。',
      '私は{P}です。',
    ],
    none: ['{P}が会議で予算について話した。', '昨日{P}から電話があった。'],
    name: (g, f) => f + g,
  },
  {
    set: 'Korean',
    locale: 'ko',
    cue: [
      '{P} 씨에게 계약서를 보내 주세요.',
      '{P}님, 안녕하세요.',
      '제 이름은 {P}입니다.',
    ],
    none: ['{P}이 회의에서 예산을 설명했다.', '어제 {P}가 전화했다.'],
    name: (g, f) => f + g,
  },
  {
    set: 'Arabic',
    locale: 'ar',
    cue: [
      'أرسل العقد إلى السيد {P} اليوم',
      'اسمي {P} وأعمل في الشركة',
      'الدكتورة {P} في الاجتماع',
    ],
    none: ['قدم {P} تقرير الميزانية', 'اتصل {P} أمس'],
    name: (g, f) => `${g} ${f}`,
  },
  {
    set: 'Russian',
    locale: 'ru',
    cue: ['Уважаемый {P}, высылаю договор.', 'Меня зовут {P}.'],
    none: ['{P} подписал договор.', 'Вчера звонил {P}.'],
    name: (g, f) => `${g} ${f}`,
  },
  {
    set: 'Turkish',
    locale: 'tr',
    cue: [
      '{P} Bey toplantıya geldi.',
      '{P} Hanım raporu gönderdi.',
      'Benim adım {P}.',
    ],
    none: ['{P} raporu gönderdi.', 'Dün {P} aradı.'],
    name: (g, f) => `${g} ${f}`,
  },
  {
    set: 'English lower case',
    locale: 'latin',
    cue: [
      'please email my colleague {P} about the rota',
      'hi {P},\nthe report is attached',
      'my name is {P} and i need help with my visa',
    ],
    none: [
      'can you write a short thank you note to {P}',
      'ask {P} to sign the form',
    ],
    name: (g, f) => `${g} ${f}`.toLowerCase(),
    lower: true,
  },
];

function namesOf(locale: string): { given: string[]; family: string[] } {
  const file = words.locale(locale);
  if (file === undefined) throw new Error(`no list ${locale}`);
  return {
    // Russian family names are gendered: male given with male family.
    given:
      locale === 'ru'
        ? [...file.given.male]
        : [...file.given.female, ...file.given.male, ...file.given.neutral],
    family:
      locale === 'ru'
        ? [...file.family.male]
        : [...file.family.any, ...file.family.male, ...file.family.female],
  };
}

function samples(): Sample[] {
  const out: Sample[] = [];
  for (const group of GROUPS) {
    const next = seeded(20261202);
    const pick = <T>(list: readonly T[]): T =>
      list[Math.floor(next() * list.length)] as T;
    const sources = group.lower ? LATIN : [group.locale];
    for (const [cue, templates] of [
      [true, group.cue],
      [false, group.none],
    ] as const) {
      for (const template of templates) {
        for (let i = 0; i < PER_TEMPLATE; i += 1) {
          const names = namesOf(pick(sources));
          const name = group.name(pick(names.given), pick(names.family));
          const start = template.indexOf('{P}');
          out.push({
            set: group.set,
            cue,
            text: template.replace('{P}', name),
            start,
            end: start + name.length,
          });
        }
      }
    }
  }
  return out;
}

// -------------------------------------------------------------- scoring

const toDetection = (span: Predicted, text: string): Detection => ({
  type: span.type,
  subtype: null,
  country: null,
  start: span.start,
  end: span.end,
  value: text.slice(span.start, span.end),
  confidence: span.score,
  validated: false,
  source: 'ner',
  status: span.score >= THRESHOLD ? 'confirmed' : 'possible',
  alternatives: [],
});

interface Recall {
  n: number;
  exact: number;
  overlap: number;
  possible: number;
}

const zero = (): Recall => ({ n: 0, exact: 0, overlap: 0, possible: 0 });

function score(
  target: Recall,
  found: readonly Detection[],
  sample: Sample,
): void {
  target.n += 1;
  const person = found.filter((d) => d.type === 'PERSON');
  const masked = person.filter((d) => d.status === 'confirmed');
  if (masked.some((d) => d.start === sample.start && d.end === sample.end)) {
    target.exact += 1;
  }
  if (masked.some((d) => d.start < sample.end && sample.start < d.end)) {
    target.overlap += 1;
  } else if (person.some((d) => d.start < sample.end && sample.start < d.end)) {
    target.possible += 1;
  }
}

const model = await loadModel();
const recall = new Map<string, { before: Recall; after: Recall }>();
const examples: string[] = [];
for (const sample of samples()) {
  const key = `${sample.set}\u0000${sample.cue ? 'cue' : 'no cue'}`;
  const entry = recall.get(key) ?? { before: zero(), after: zero() };
  recall.set(key, entry);
  const spans = (await predict(model, sample.text)).map((span) =>
    toDetection(span, sample.text),
  );
  const above = spans.filter((d) => d.confidence >= 0.3);
  score(entry.before, above, sample);
  const merged = mergeDictionary(
    sample.text,
    above,
    detectDictionaryNames(sample.text, lists, [], above),
  );
  score(entry.after, merged, sample);
  if (examples.length < 14 && sample.start === 0 && entry.after.n === 1) {
    examples.push(sample.text.replace(/\n/gu, ' '));
  }
}

// -------------------------------------------------------- false positives

interface FalsePositives {
  sentences: number;
  confirmed: number;
  possible: number;
  /** Confirmed spans over a real person (CoNLL only). */
  overPerson?: number;
  examples?: string[];
}

function dictionaryOn(
  texts: readonly { text: string; persons?: readonly [number, number][] }[],
  keepExamples: boolean,
): FalsePositives {
  const out: FalsePositives = {
    sentences: texts.length,
    confirmed: 0,
    possible: 0,
    overPerson: 0,
    examples: [],
  };
  for (const { text, persons } of texts) {
    for (const found of detectDictionaryNames(text, lists, [], [])) {
      const real =
        persons?.some(([s, e]) => found.start < e && s < found.end) ?? false;
      if (real) {
        out.overPerson = (out.overPerson ?? 0) + 1;
        continue;
      }
      if (found.status === 'confirmed') out.confirmed += 1;
      else out.possible += 1;
      if (keepExamples && (out.examples?.length ?? 0) < 6) {
        out.examples?.push(`${found.value} (${found.status})`);
      }
    }
  }
  return out;
}

const conllAt = (() => {
  const flag = process.argv.indexOf('--conll');
  return flag === -1
    ? at('../../ml/convert/out/conll2003')
    : (process.argv[flag + 1] ?? '');
})();
const conll = existsSync(`${conllAt}/test.txt`) ? conllExamples(conllAt) : [];
const persons = (
  gold: readonly { start: number; end: number; type: string }[],
) =>
  gold
    .filter((g) => g.type === 'PERSON')
    .map((g): [number, number] => [g.start, g.end]);
const conllCased = dictionaryOn(
  conll.map((e) => ({ text: e.text, persons: persons(e.gold) })),
  false,
);
const conllLower = dictionaryOn(
  conll.map((e) => ({ text: e.text.toLowerCase(), persons: persons(e.gold) })),
  false,
);

const tatoeba: Record<string, FalsePositives> = {};
for (const code of ['cmn', 'jpn', 'kor', 'ara', 'rus', 'tur']) {
  const file = `${TATOEBA}${code}.txt`;
  if (!existsSync(file)) continue;
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
  tatoeba[code] = dictionaryOn(
    lines.map((text) => ({ text })),
    true,
  );
}

// --------------------------------------------------------------- report

const pct = (part: number, whole: number): string =>
  whole === 0 ? '–' : ((100 * part) / whole).toFixed(1);
const per1000 = (part: number, whole: number): string =>
  whole === 0 ? '–' : ((1000 * part) / whole).toFixed(1);

const rows = [...recall.entries()].map(([key, value]) => {
  const [set = '', cue = ''] = key.split('\u0000');
  return { set, cue, ...value };
});
writeFileSync(
  `${OUT}names-results.json`,
  `${JSON.stringify(
    {
      threshold: THRESHOLD,
      perTemplate: PER_TEMPLATE,
      seed: 20261202,
      recall: rows,
      conll: { cased: conllCased, lower: conllLower },
      // Counts only: no Tatoeba text goes into the committed results.
      tatoeba: Object.fromEntries(
        Object.entries(tatoeba).map(([code, r]) => [
          code,
          {
            sentences: r.sentences,
            confirmed: r.confirmed,
            possible: r.possible,
          },
        ]),
      ),
    },
    null,
    2,
  )}\n`,
);

const md = `# Hybrid name detection (P7.4)

Written by \`npm run measure:names\` (extension/scripts/measure-names.ts).
Model: the shipped interim model, masking threshold ${THRESHOLD.toFixed(2)}.
Prompts: ${PER_TEMPLATE.toString()} per template, names drawn from the stand-in word lists (seed 20261202), fictional.

## PERSON recall, model alone → model + name lists

"Masked" = a confirmed span (exact span / any overlap); "possible" = only a
span below the threshold or a dictionary "possible" overlaps it (not masked).

| Set | Cue | n | Exact before | Exact after | Overlap before | Overlap after | Possible only after |
|---|---|---|---|---|---|---|---|
${rows
  .map(
    (r) =>
      `| ${r.set} | ${r.cue} | ${r.before.n.toString()} | ${pct(r.before.exact, r.before.n)} | ${pct(r.after.exact, r.after.n)} | ${pct(r.before.overlap, r.before.n)} | ${pct(r.after.overlap, r.after.n)} | ${pct(r.after.possible, r.after.n)} |`,
  )
  .join('\n')}

Example prompts: ${examples.map((e) => `"${e}"`).join('; ')}.

## False positives of the name lists (dictionary alone)

| Text | Sentences | Confirmed spans per 1,000 | Possible spans per 1,000 |
|---|---|---|---|
| CoNLL-2003 test, as written (spans over no real person) | ${conllCased.sentences.toString()} | ${per1000(conllCased.confirmed, conllCased.sentences)} | ${per1000(conllCased.possible, conllCased.sentences)} |
| CoNLL-2003 test, lower-cased (spans over no real person) | ${conllLower.sentences.toString()} | ${per1000(conllLower.confirmed, conllLower.sentences)} | ${per1000(conllLower.possible, conllLower.sentences)} |
${Object.entries(tatoeba)
  .map(
    ([code, r]) =>
      `| Tatoeba ${code} (all spans; some are real names) | ${r.sentences.toString()} | ${per1000(r.confirmed, r.sentences)} | ${per1000(r.possible, r.sentences)} |`,
  )
  .join('\n')}

Sentences from Tatoeba (https://tatoeba.org), CC BY 2.0 FR; evaluation only,
not committed (ml/calibration/tatoeba-sources.json). CoNLL-2003: local copy,
research use only (ml/convert/release/MODEL_CARD.md).
`;
writeFileSync(`${OUT}names-results.md`, md);
console.log(md);
// For review on this machine only (never written to the results files).
for (const [code, r] of Object.entries(tatoeba)) {
  console.log(`${code} spans: ${(r.examples ?? []).join(', ') || 'none'}`);
}
