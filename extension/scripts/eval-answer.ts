/**
 * Answer quality (P13, paper target: the LLM-judge score with stand-ins
 * within 10% of unmasked, and better than tags and deletion).
 *
 * Conditions, for each of the 210 tasks (scripts/answer/tasks.ts):
 * - unmasked: the prompt as written (two samples: the second measures how
 *   much two answers to the same prompt differ by chance);
 * - PromptVeil: the extension's masking and restoration in the browser
 *   (tests/e2e/eval-answer.ts writes eval/answer/standins.jsonl);
 * - tags: typed placeholders ([PERSON_1], …) for exactly the values the
 *   template inserted, and the placeholders in the answer replaced by the
 *   real values afterwards (the best case for a placeholder tool);
 * - deletion: the inserted values removed (nothing to restore).
 * Every answer comes from the same model and settings (ANSWER_MODEL, its
 * default sampling, no system prompt), cached.
 *
 * Measures:
 * - judge: a larger model (JUDGE_MODEL) sees the request as the user wrote
 *   it and the five final answers in a seeded random order under neutral
 *   labels, and scores each from 1 to 10 (JSON schema); it never learns
 *   which condition an answer came from;
 * - similarity: cosine similarity of each final answer's embedding to the
 *   first unmasked answer's (the second unmasked sample is the reference);
 * - details kept: of the inserted values the first unmasked answer
 *   contains, the share each final answer contains;
 * - placeholders left (tags) and stand-ins left visible (PromptVeil).
 * Means with 95% bootstrap intervals (1,000 paired resamples over tasks,
 * seeded); the ratio to unmasked and the differences to the baselines are
 * bootstrapped as pairs.
 *
 *   node scripts/eval-answer.ts tasks     writes eval/answer/tasks.jsonl
 *   node scripts/eval-answer.ts answers   unmasked (2), tags, deletion
 *   node scripts/eval-answer.ts judge     needs every PromptVeil record
 *   node scripts/eval-answer.ts score     eval/results/answer/*
 *
 * answers, judge and score need GEMINI_API_KEY unless everything is cached.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StandInRecord } from '../tests/e2e/eval-answer.ts';
import { carries } from '../tests/e2e/checks/common.ts';
import {
  ANSWER_MODEL,
  EMBED_MODEL,
  JUDGE_MODEL,
  PATHS,
  TASKS_SHA256,
} from './answer/config.ts';
import {
  cachedGeneration,
  embed,
  generate,
  JsonlCache,
  type Generation,
} from './answer/gemini.ts';
import { buildTasks, taskFile, TASK_KINDS, type Task } from './answer/tasks.ts';
import {
  parseGrades,
  PLACEHOLDER,
  restoreTags,
  standInsOf,
  standInVisible,
} from './answer/scoring.ts';

const CONDITIONS = [
  'unmasked',
  'unmasked2',
  'promptveil',
  'tags',
  'deletion',
] as const;
type Condition = (typeof CONDITIONS)[number];
const LABELS = ['A', 'B', 'C', 'D', 'E'] as const;
const BOOTSTRAP = 1000;
const BOOTSTRAP_SEED = 1302;

const tasks = buildTasks();
const file = taskFile(tasks);
if (file.sha256 !== TASKS_SHA256) {
  throw new Error('the task set changed; update TASKS_SHA256 on purpose');
}

const step = process.argv[2];

// ----------------------------------------------------------------- tasks

if (step === 'tasks') {
  mkdirSync(join(PATHS.tasks, '..'), { recursive: true });
  writeFileSync(PATHS.tasks, file.text);
  console.log(`${tasks.length.toString()} tasks, sha256 ${file.sha256}`);
  process.exit(0);
}

const generations = new JsonlCache<Generation>(PATHS.generations);
const judgements = new JsonlCache<Generation>(PATHS.judgements);

/** The prompt each model-side condition sends. */
function promptOf(
  task: Task,
  condition: 'unmasked' | 'unmasked2' | 'tags' | 'deletion',
): string {
  if (condition === 'tags') return task.tags;
  if (condition === 'deletion') return task.deletion;
  return task.prompt;
}

const answerOf = (
  task: Task,
  condition: 'unmasked' | 'unmasked2' | 'tags' | 'deletion',
): Promise<Generation> =>
  generate(generations, {
    model: ANSWER_MODEL,
    prompt: promptOf(task, condition),
    sample: condition === 'unmasked2' ? 1 : 0,
  });

// --------------------------------------------------------------- answers

if (step === 'answers') {
  let n = 0;
  for (const task of tasks) {
    for (const condition of [
      'unmasked',
      'unmasked2',
      'tags',
      'deletion',
    ] as const) {
      await answerOf(task, condition);
    }
    n += 1;
    if (n % 10 === 0) console.log(`${n.toString()}/${tasks.length.toString()}`);
  }
  console.log(`answers cached: ${generations.size.toString()}`);
  process.exit(0);
}

// ------------------------------------------------------- final answers

function readStandIns(): Map<string, StandInRecord> {
  const out = new Map<string, StandInRecord>();
  if (!existsSync(PATHS.standIns)) return out;
  for (const line of readFileSync(PATHS.standIns, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const record = JSON.parse(line) as StandInRecord;
    out.set(record.id, record);
  }
  return out;
}

interface Finals {
  readonly text: Record<Condition, string>;
  readonly record: StandInRecord;
}

async function finalsOf(
  task: Task,
  standIns: Map<string, StandInRecord>,
): Promise<Finals> {
  const record = standIns.get(task.id);
  if (record === undefined) {
    throw new Error(
      `${task.id}: no PromptVeil record (run tests/e2e/eval-answer.ts)`,
    );
  }
  const [unmasked, unmasked2, tags, deletion] = await Promise.all([
    answerOf(task, 'unmasked'),
    answerOf(task, 'unmasked2'),
    answerOf(task, 'tags'),
    answerOf(task, 'deletion'),
  ]);
  return {
    record,
    text: {
      unmasked: unmasked.text,
      unmasked2: unmasked2.text,
      promptveil: record.restored,
      tags: restoreTags(task, tags.text),
      deletion: deletion.text,
    },
  };
}

// ----------------------------------------------------------------- judge

const hashUnit = (label: string): number =>
  createHash('sha256')
    .update(`${BOOTSTRAP_SEED.toString()} ${label}`)
    .digest()
    .readUInt32BE(0) /
  2 ** 32;

/** The conditions in the order the judge sees them for this task. */
function judgeOrder(task: Task): Condition[] {
  return CONDITIONS.map((condition, i) => ({
    condition,
    key: hashUnit(`${task.id} judge order ${i.toString()}`),
  }))
    .sort((a, b) => a.key - b.key)
    .map(({ condition }) => condition);
}

function judgePrompt(task: Task, answers: readonly string[]): string {
  const blocks = answers
    .map(
      (answer, i) =>
        `<answer label="${LABELS[i] ?? ''}">\n${answer}\n</answer>`,
    )
    .join('\n\n');
  return [
    "You are grading an AI assistant's answers to a user's request.",
    '',
    'The request, exactly as the user wrote it:',
    `<request>\n${task.prompt}\n</request>`,
    '',
    `Below are ${answers.length.toString()} candidate answers, labelled ${LABELS.slice(0, answers.length).join(', ')}. Grade each one on its own from 1 (useless) to 10 (excellent) for how well it serves this user: it does what was asked, is correct and complete, and uses the user's details (names, organisations, contact details, numbers, addresses, dates) correctly wherever the answer needs them. Lower the grade for an answer that leaves out details the request needs, uses wrong or invented details, or contains placeholders or blanks where a detail belongs. Do not reward length for its own sake.`,
    '',
    blocks,
    '',
    `Reply with JSON only: one integer grade per label, for example ${JSON.stringify(Object.fromEntries(LABELS.slice(0, answers.length).map((label) => [label, 7])))}.`,
  ].join('\n');
}

/** Tries of a judgement whose reply is not the grades asked for. */
const JUDGE_TRIES = 3;

async function judge(
  task: Task,
  finals: Finals,
): Promise<Record<Condition, number>> {
  const order = judgeOrder(task);
  const prompt = judgePrompt(
    task,
    order.map((condition) => finals.text[condition]),
  );
  const labels = LABELS.slice(0, order.length);
  // A reply that is not the grades asked for is asked again (another
  // sample); every reply stays in the cache.
  for (let sample = 0; sample < JUDGE_TRIES; sample += 1) {
    const generation = await generate(judgements, {
      model: JUDGE_MODEL,
      prompt,
      sample,
    });
    const grades = parseGrades(generation.text, labels);
    if (grades === null) continue;
    const out = {} as Record<Condition, number>;
    order.forEach((condition, i) => {
      out[condition] = grades[labels[i] ?? ''] ?? NaN;
    });
    return out;
  }
  throw new Error(
    `${task.id}: no usable judgement in ${JUDGE_TRIES.toString()} tries`,
  );
}

/** True when the task's five answers are all in hand (no request). */
function answersReady(
  task: Task,
  standIns: ReadonlyMap<string, StandInRecord>,
): boolean {
  return (
    standIns.has(task.id) &&
    (['unmasked', 'unmasked2', 'tags', 'deletion'] as const).every(
      (condition) =>
        cachedGeneration(generations, {
          model: ANSWER_MODEL,
          prompt: promptOf(task, condition),
          sample: condition === 'unmasked2' ? 1 : 0,
        }) !== undefined,
    )
  );
}

/** The task's cached judgement, or null (no request). */
function cachedJudgement(
  task: Task,
  finals: Finals,
): Record<Condition, number> | null {
  const order = judgeOrder(task);
  const prompt = judgePrompt(
    task,
    order.map((condition) => finals.text[condition]),
  );
  const labels = LABELS.slice(0, order.length);
  for (let sample = 0; sample < JUDGE_TRIES; sample += 1) {
    const generation = cachedGeneration(judgements, {
      model: JUDGE_MODEL,
      prompt,
      sample,
    });
    if (generation === undefined) return null;
    const grades = parseGrades(generation.text, labels);
    if (grades === null) continue;
    const out = {} as Record<Condition, number>;
    order.forEach((condition, i) => {
      out[condition] = grades[labels[i] ?? ''] ?? NaN;
    });
    return out;
  }
  return null;
}

if (step === 'judge') {
  // Tasks whose five answers are all in hand; the others wait (their
  // answers may still be missing, e.g. after a daily quota).
  const standIns = readStandIns();
  const ready = tasks.filter((task) => answersReady(task, standIns));
  let n = 0;
  for (const task of ready) {
    await judge(task, await finalsOf(task, standIns));
    n += 1;
    if (n % 10 === 0) console.log(`${n.toString()}/${ready.length.toString()}`);
  }
  console.log(
    `judged ${ready.length.toString()} of ${tasks.length.toString()} tasks (the rest wait for their answers)`,
  );
  process.exit(0);
}

if (step !== 'score') {
  throw new Error(
    'usage: node scripts/eval-answer.ts tasks|answers|judge|score',
  );
}

// ----------------------------------------------------------------- score

interface Row {
  task: Task;
  grades: Record<Condition, number>;
  similarity: Record<Condition, number>;
  /** Inserted full values in the first unmasked answer. */
  expected: number;
  kept: Record<Condition, number>;
  placeholdersLeft: number;
  standInsVisible: number;
  standInsAligned: boolean;
  sentAsWritten: number;
  userShown: boolean;
}

const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  a.forEach((x, i) => {
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  });
  return dot / Math.sqrt(na * nb);
};

const standIns = readStandIns();
const embeddings = new JsonlCache<number[]>(PATHS.embeddings);
/**
 * --interim: only the tasks whose answers and judgement are already cached
 * (no answer or judge request), written as results-interim.*.
 */
const interim = process.argv.includes('--interim');
const rows: Row[] = [];
for (const task of tasks) {
  if (interim && !answersReady(task, standIns)) continue;
  const finals = await finalsOf(task, standIns);
  const judged = interim ? cachedJudgement(task, finals) : null;
  if (interim && judged === null) continue;
  const grades = judged ?? (await judge(task, finals));
  const vectors = await embed(
    embeddings,
    EMBED_MODEL,
    CONDITIONS.map((condition) => finals.text[condition]),
  );
  const base = vectors[0] ?? [];
  const similarity = {} as Record<Condition, number>;
  CONDITIONS.forEach((condition, i) => {
    similarity[condition] = cosine(base, vectors[i] ?? []);
  });
  const full = task.values.filter(
    (v) => v.slot !== 'first' && v.slot !== 'first2',
  );
  const expectedValues = full.filter((v) =>
    carries(finals.text.unmasked, v.value),
  );
  const kept = {} as Record<Condition, number>;
  for (const condition of CONDITIONS) {
    kept[condition] = expectedValues.filter((v) =>
      carries(finals.text[condition], v.value),
    ).length;
  }
  const map = standInsOf(task, finals.record.masked);
  const visible =
    map === null
      ? 0
      : [...map.entries()].filter(([real, standIn]) =>
          standInVisible(finals.text.promptveil, real, standIn),
        ).length;
  rows.push({
    task,
    grades,
    similarity,
    expected: expectedValues.length,
    kept,
    placeholdersLeft: (finals.text.tags.match(PLACEHOLDER) ?? []).length,
    standInsVisible: visible,
    standInsAligned: map !== null,
    sentAsWritten: finals.record.sentAsWritten.length,
    userShown: finals.record.userShown,
  });
}

/** A seeded generator for the bootstrap (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs: readonly number[]): number =>
  xs.reduce((s, x) => s + x, 0) / xs.length;

interface Interval {
  value: number;
  low: number;
  high: number;
}

/** A statistic of the rows, its 95% bootstrap interval over tasks. */
function interval(
  subset: readonly Row[],
  statistic: (rows: readonly Row[]) => number,
): Interval {
  const random = rng(BOOTSTRAP_SEED);
  const values: number[] = [];
  for (let b = 0; b < BOOTSTRAP; b += 1) {
    const sample = Array.from(
      subset,
      () => subset[Math.floor(random() * subset.length)] ?? subset[0],
    ).filter((row): row is Row => row !== undefined);
    values.push(statistic(sample));
  }
  values.sort((x, y) => x - y);
  return {
    value: statistic(subset),
    low: values[Math.floor(0.025 * BOOTSTRAP)] ?? NaN,
    high: values[Math.ceil(0.975 * BOOTSTRAP) - 1] ?? NaN,
  };
}

const grade = (condition: Condition) => (rs: readonly Row[]) =>
  mean(rs.map((r) => r.grades[condition]));
const similar = (condition: Condition) => (rs: readonly Row[]) =>
  mean(rs.map((r) => r.similarity[condition]));
const keptShare = (condition: Condition) => (rs: readonly Row[]) => {
  const expected = rs.reduce((s, r) => s + r.expected, 0);
  return expected === 0
    ? NaN
    : rs.reduce((s, r) => s + r.kept[condition], 0) / expected;
};
const ratio = (condition: Condition) => (rs: readonly Row[]) =>
  grade(condition)(rs) / grade('unmasked')(rs);
const difference = (a: Condition, b: Condition) => (rs: readonly Row[]) =>
  grade(a)(rs) - grade(b)(rs);

const fmt = (x: Interval, digits = 2): string =>
  `${x.value.toFixed(digits)} (${x.low.toFixed(digits)}–${x.high.toFixed(digits)})`;
const pct = (x: Interval): string =>
  `${(100 * x.value).toFixed(1)}% (${(100 * x.low).toFixed(1)}–${(100 * x.high).toFixed(1)})`;

const NAMES: Record<Condition, string> = {
  unmasked: 'Unmasked',
  unmasked2: 'Unmasked, second sample',
  promptveil: 'PromptVeil (stand-ins, restored)',
  tags: 'Tags (placeholders, restored)',
  deletion: 'Deletion',
};

/** A statistic per condition, with its interval. */
function perCondition(
  statistic: (condition: Condition) => (rs: readonly Row[]) => number,
): Record<Condition, Interval> {
  const out = {} as Record<Condition, Interval>;
  for (const condition of CONDITIONS) {
    out[condition] = interval(rows, statistic(condition));
  }
  return out;
}

const summary = {
  tasks: rows.length,
  answerModel: ANSWER_MODEL,
  judgeModel: JUDGE_MODEL,
  embedModel: EMBED_MODEL,
  modelVersions: [
    ...new Set([...standIns.values()].map((r) => r.modelVersion)),
  ],
  tasksSha256: TASKS_SHA256,
  grades: perCondition(grade),
  similarity: perCondition(similar),
  detailsKept: perCondition(keptShare),
  ratioToUnmasked: {
    promptveil: interval(rows, ratio('promptveil')),
    unmasked2: interval(rows, ratio('unmasked2')),
    tags: interval(rows, ratio('tags')),
    deletion: interval(rows, ratio('deletion')),
  },
  differences: {
    promptveilMinusTags: interval(rows, difference('promptveil', 'tags')),
    promptveilMinusDeletion: interval(
      rows,
      difference('promptveil', 'deletion'),
    ),
    promptveilMinusUnmasked: interval(
      rows,
      difference('promptveil', 'unmasked'),
    ),
  },
  byKind: Object.fromEntries(
    TASK_KINDS.map((kind) => {
      const subset = rows.filter((r) => r.task.kind === kind);
      return [
        kind,
        Object.fromEntries(CONDITIONS.map((c) => [c, grade(c)(subset)])),
      ];
    }),
  ),
  promptveil: {
    valuesInserted: rows.reduce((s, r) => s + r.task.values.length, 0),
    valuesSentAsWritten: rows.reduce((s, r) => s + r.sentAsWritten, 0),
    tasksAligned: rows.filter((r) => r.standInsAligned).length,
    standInsVisible: rows.reduce((s, r) => s + r.standInsVisible, 0),
    userMessagesShown: rows.filter((r) => r.userShown).length,
  },
  tags: { placeholdersLeft: rows.reduce((s, r) => s + r.placeholdersLeft, 0) },
};

const suffix = interim ? '-interim' : '';
mkdirSync(PATHS.results, { recursive: true });
writeFileSync(
  join(PATHS.results, `results${suffix}.json`),
  JSON.stringify(summary, null, 2) + '\n',
);
const csv =
  [
    [
      'id',
      'kind',
      ...CONDITIONS.map((c) => `grade_${c}`),
      ...CONDITIONS.map((c) => `similarity_${c}`),
      'expected',
      ...CONDITIONS.map((c) => `kept_${c}`),
      'sent_as_written',
      'standins_visible',
      'placeholders_left',
    ].join(','),
    ...rows.map((r) =>
      [
        r.task.id,
        r.task.kind,
        ...CONDITIONS.map((c) => r.grades[c].toString()),
        ...CONDITIONS.map((c) => r.similarity[c].toFixed(4)),
        r.expected.toString(),
        ...CONDITIONS.map((c) => r.kept[c].toString()),
        r.sentAsWritten.toString(),
        r.standInsVisible.toString(),
        r.placeholdersLeft.toString(),
      ].join(','),
    ),
  ].join('\n') + '\n';
writeFileSync(join(PATHS.results, `per-task${suffix}.csv`), csv);

const r = summary.ratioToUnmasked.promptveil;
const d1 = summary.differences.promptveilMinusTags;
const d2 = summary.differences.promptveilMinusDeletion;
const md = [
  interim
    ? `# Answer quality (P13), interim: ${rows.length.toString()} of ${tasks.length.toString()} tasks`
    : '# Answer quality (P13)',
  '',
  `${rows.length.toString()} tasks (7 kinds × 30), one answer per condition from ${ANSWER_MODEL} (default sampling, no system prompt; served as ${summary.modelVersions.join(', ')}), graded blind by ${JUDGE_MODEL} (1–10, five answers per task in a seeded random order), similarity with ${EMBED_MODEL}. 95% bootstrap intervals over tasks (${BOOTSTRAP.toString()} paired resamples).`,
  '',
  '| Condition | Judge score | Similarity to unmasked | Details kept |',
  '|---|---|---|---|',
  ...CONDITIONS.map(
    (c) =>
      `| ${NAMES[c]} | ${fmt(summary.grades[c])} | ${c === 'unmasked' ? '1 (reference)' : fmt(summary.similarity[c], 3)} | ${c === 'unmasked' ? '100% (reference)' : pct(summary.detailsKept[c])} |`,
  ),
  '',
  '## Targets',
  '',
  `- PromptVeil's score relative to unmasked: ${pct(r)}; target at least 90%: **${r.value >= 0.9 ? 'met' : 'not met'}** (lower bound ${(100 * r.low).toFixed(1)}%). For reference, the second unmasked sample scores ${pct(summary.ratioToUnmasked.unmasked2)}.`,
  `- PromptVeil minus tags: ${fmt(d1)}; minus deletion: ${fmt(d2)}. Better than both: **${d1.low > 0 && d2.low > 0 ? 'yes' : d1.value > 0 && d2.value > 0 ? 'higher on average, interval includes 0' : 'no'}**.`,
  '',
  '## Judge score by task kind',
  '',
  `| Kind | ${CONDITIONS.map((c) => NAMES[c]).join(' | ')} |`,
  `|---|${CONDITIONS.map(() => '---').join('|')}|`,
  ...TASK_KINDS.map(
    (kind) =>
      `| ${kind} | ${CONDITIONS.map((c) => (summary.byKind[kind]?.[c] ?? NaN).toFixed(2)).join(' | ')} |`,
  ),
  '',
  '## PromptVeil condition',
  '',
  `- Inserted values sent as written (the detector missed them): ${summary.promptveil.valuesSentAsWritten.toString()} of ${summary.promptveil.valuesInserted.toString()}.`,
  `- Stand-ins still visible in the restored answers: ${summary.promptveil.standInsVisible.toString()} (tasks whose masked prompt could be aligned with the original: ${summary.promptveil.tasksAligned.toString()} of ${rows.length.toString()}).`,
  `- User messages shown with the real values: ${summary.promptveil.userMessagesShown.toString()} of ${rows.length.toString()}.`,
  `- Placeholders the tags condition could not restore: ${summary.tags.placeholdersLeft.toString()}.`,
  '',
].join('\n');
writeFileSync(join(PATHS.results, `results${suffix}.md`), md);
console.log(md);
