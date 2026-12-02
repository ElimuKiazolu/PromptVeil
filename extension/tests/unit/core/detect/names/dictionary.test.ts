import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  detectDictionaryNames,
  localesFor,
  mergeDictionary,
  type NameLists,
} from '@/src/core/detect/names/dictionary.ts';
import { createNameLists } from '@/src/core/detect/names/lists.ts';
import { createWordStore } from '@/src/core/surrogate/words/store.ts';
import type { Detection } from '@/src/shared/entities.ts';

// Names come from the shipped stand-in word lists (fictional combinations).
const readList = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../../public/data/${name}.json`, import.meta.url),
      'utf8',
    ),
  );

const COMMON = new Set(['will', 'grace', 'best', 'team']);
let lists: NameLists;

beforeAll(async () => {
  const store = createWordStore((name) => Promise.resolve(readList(name)));
  await store.loadIndex();
  await store.loadLocales(['zh_CN', 'ja', 'ko', 'ar', 'ru', 'tr']);
  lists = createNameLists(store, (word) => COMMON.has(word));
});

const names = (text: string, rules: Detection[] = []) =>
  detectDictionaryNames(text, lists, rules, rules).map(
    (d) => `${d.value}:${d.status}`,
  );

describe('dictionary names', () => {
  it('chooses the lists by script and cue', () => {
    expect(localesFor('Hello there')).toEqual([]);
    expect(localesFor('李国强先生')).toEqual(['zh_CN', 'ja']);
    expect(localesFor('김건호 씨')).toEqual(['ko']);
    expect(localesFor('Arya Hanım')).toEqual(['tr']);
  });

  it('finds Chinese names with a cue, possible without', () => {
    expect(names('请把报告发给李国强先生。')).toEqual(['李国强:confirmed']);
    expect(names('我叫王国栋，在北京工作。')).toEqual(['王国栋:confirmed']);
    expect(names('李国强在会议上发言。')).toEqual(['李国强:possible']);
  });

  it('finds Japanese names before an honorific', () => {
    expect(names('中田さんに連絡してください。')).toContain('中田:confirmed');
  });

  it('finds Korean names with an honorific', () => {
    expect(names('김건호 씨에게 전화하세요.')).toEqual(['김건호:confirmed']);
    expect(names('김건호님, 안녕하세요.')).toEqual(['김건호:confirmed']);
  });

  it('finds Arabic names after a title', () => {
    expect(names('أرسل الرسالة إلى السيد أشرف الخليفي اليوم')).toEqual([
      'أشرف الخليفي:confirmed',
    ]);
  });

  it('finds Russian names by patronymic and surname', () => {
    expect(names('Позвоните Иван Петрович Архипов завтра.')).toEqual([
      'Иван Петрович Архипов:confirmed',
    ]);
    expect(names('Отчёт подготовила Афанасьева Анна.')).toEqual([
      'Афанасьева Анна:confirmed',
    ]);
    expect(names('Меня зовут Иван.')).toEqual(['Иван:confirmed']);
    expect(names('Иван пришёл.')).toEqual([]);
  });

  it('finds Turkish names with Bey or Hanım', () => {
    expect(names('Arya Akbulut Hanım toplantıda.')).toEqual([
      'Arya Akbulut:confirmed',
    ]);
  });

  it('finds lower-case names only with a cue', () => {
    expect(names('please email my colleague olivia hughes today')).toEqual([
      'olivia hughes:confirmed',
    ]);
    expect(names('hi olivia,\nthe report is ready')).toEqual([
      'olivia:confirmed',
    ]);
    expect(names('olivia hughes said the report is ready')).toEqual([]);
    expect(names('we will see the team tomorrow')).toEqual([]);
    expect(names('my colleague will help')).toEqual([]);
  });

  it('confirms a lower-case full name next to a confirmed rule value', () => {
    const text = 'olivia hughes, 07400 123456';
    const phone: Detection = {
      type: 'PHONE',
      subtype: null,
      country: 'GB',
      start: 15,
      end: 27,
      value: '07400 123456',
      confidence: 1,
      validated: true,
      source: 'rule',
      status: 'confirmed',
      alternatives: [],
    };
    expect(names(text, [phone])).toEqual(['olivia hughes:confirmed']);
  });

  it('leaves ordinary text alone', () => {
    for (const text of [
      'The quarterly report is due on Friday.',
      'the meeting went well and everyone agreed',
      '今天天气很好，我们去公园散步。',
      '会議は明日の午後に開かれます。',
      '오늘 회의는 오후에 있습니다.',
      'الاجتماع غدا في الصباح',
      'Сегодня хорошая погода.',
      'Toplantı yarın sabah.',
    ]) {
      expect(names(text)).toEqual([]);
    }
  });
});

describe('dictionary names over partial model spans', () => {
  it('replaces a model PERSON span that a confirmed name contains', () => {
    const text = 'please email my colleague olivia hughes today';
    const start = text.indexOf('hughes');
    const partial: Detection = {
      type: 'PERSON',
      subtype: null,
      country: null,
      start,
      end: start + 'hughes'.length,
      value: 'hughes',
      confidence: 0.5,
      validated: false,
      source: 'ner',
      status: 'confirmed',
      alternatives: [],
    };
    const names = detectDictionaryNames(text, lists, [], [partial]);
    expect(names.map((d) => d.value)).toEqual(['olivia hughes']);
    expect(mergeDictionary(text, [partial], names).map((d) => d.value)).toEqual(
      ['olivia hughes'],
    );
  });

  it('never replaces a rule finding', () => {
    const text = 'please email my colleague olivia hughes today';
    const start = text.indexOf('hughes');
    const rule: Detection = {
      type: 'PERSON',
      subtype: null,
      country: null,
      start,
      end: start + 6,
      value: 'hughes',
      confidence: 1,
      validated: false,
      source: 'rule',
      status: 'confirmed',
      alternatives: [],
    };
    expect(detectDictionaryNames(text, lists, [], [rule])).toEqual([]);
  });
});

describe('Turkish cues and honorific model spans', () => {
  it('reads Hanım as a word end and replaces a model span with the honorific', () => {
    const text = 'Arya Akbulut Hanım toplantıda.';
    expect(names(text)).toEqual(['Arya Akbulut:confirmed']);
    const model: Detection = {
      type: 'PERSON',
      subtype: null,
      country: null,
      start: 0,
      end: 'Arya Akbulut Hanım'.length,
      value: 'Arya Akbulut Hanım',
      confidence: 0.8,
      validated: false,
      source: 'ner',
      status: 'confirmed',
      alternatives: [],
    };
    const found = detectDictionaryNames(text, lists, [], [model]);
    expect(mergeDictionary(text, [model], found).map((d) => d.value)).toEqual([
      'Arya Akbulut',
    ]);
  });

  it('keeps a model span that covers more than a name and an honorific', () => {
    const text = 'Arya Akbulut Demir Hanım toplantıda.';
    const model: Detection = {
      type: 'PERSON',
      subtype: null,
      country: null,
      start: 0,
      end: 'Arya Akbulut Demir'.length,
      value: 'Arya Akbulut Demir',
      confidence: 0.8,
      validated: false,
      source: 'ner',
      status: 'confirmed',
      alternatives: [],
    };
    const found = detectDictionaryNames(text, lists, [], [model]);
    expect(mergeDictionary(text, [model], found).map((d) => d.value)).toEqual([
      'Arya Akbulut Demir',
    ]);
  });
});
