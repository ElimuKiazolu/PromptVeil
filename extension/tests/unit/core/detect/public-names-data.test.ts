import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUBLIC_NAMES, readSources } from '@/scripts/opendata/sources.ts';
import {
  buildPublicNameList,
  isCommonName,
  knownNamesFrom,
  type ExtractedPublicNames,
} from '@/scripts/public-names.ts';
import { streetWordsFrom } from '@/scripts/street-words.ts';
import {
  STREET_TYPES_AFTER,
  STREET_TYPES_BEFORE,
  STREET_TYPES_GLUED,
} from '@/src/core/addresses/street-words.generated.ts';
import {
  parsePublicNameList,
  publicNameKey,
} from '@/src/core/detect/public-names.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const SHIPPED = at('../../../../public/lists/public-names.json');
const NAME_INDEX = at('../../../../public/data/names.json');

describe('public-name list', () => {
  const extractedText = readFileSync(PUBLIC_NAMES, 'utf8');
  const extracted = JSON.parse(extractedText) as ExtractedPublicNames;
  const known = knownNamesFrom(
    JSON.parse(readFileSync(NAME_INDEX, 'utf8')) as {
      groups: Record<string, string>;
    },
  );

  it('extracted list matches its recorded checksum', () => {
    const sha256 = createHash('sha256').update(extractedText).digest('hex');
    expect(sha256).toBe(readSources().publicNames);
  });

  it('is exactly what the extracted names and the name index give (npm run generate:public-names)', () => {
    const shipped = readFileSync(SHIPPED, 'utf8');
    const { list } = buildPublicNameList(extracted, known);
    expect(shipped).toBe(`${JSON.stringify(list)}\n`);
    expect(parsePublicNameList(JSON.parse(shipped))).toEqual(list);
  });

  it('stays small (about 1 MB) and holds normalised, sorted names', () => {
    const shipped = readFileSync(SHIPPED, 'utf8');
    expect(shipped.length).toBeLessThan(1_200_000);
    const list = parsePublicNameList(JSON.parse(shipped));
    for (const names of [list.people, list.organisations]) {
      expect([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(
        names,
      );
      expect(names.every((name) => publicNameKey(name) === name)).toBe(true);
    }
  });

  it('requires more notability of a common-looking name', () => {
    // Names from the stand-in lists, not real people.
    expect(isCommonName('james smith', known)).toBe(true);
    expect(isCommonName('zbigniew xylophone', known)).toBe(false);
    const sample: ExtractedPublicNames = {
      version: 1,
      people: [
        ['James Smith', 60, 1],
        ['James Smith Two', 60, 1],
        ['Zbigniew Xylophone', 41, 1],
        ['Below Threshold', 39, 1],
      ],
      organisations: [
        ['Acme Logistics', 20, 1],
        ['Tiny Club', 19, 1],
      ],
    };
    const { list, stats } = buildPublicNameList(sample, known);
    expect(list.people).toContain('zbigniew xylophone');
    expect(list.people).not.toContain('james smith');
    expect(list.people).not.toContain('below threshold');
    expect(list.organisations).toEqual(['acme logistics']);
    expect(stats.commonDropped).toBeGreaterThanOrEqual(1);
    const loose = buildPublicNameList(sample, known, { strict: false });
    expect(loose.list.people).toContain('james smith');
  });
});

describe('street words', () => {
  it('are exactly what the bundled word lists give (npm run generate:street-words)', () => {
    expect({
      before: STREET_TYPES_BEFORE,
      after: STREET_TYPES_AFTER,
      glued: STREET_TYPES_GLUED,
    }).toEqual(streetWordsFrom(at('../../../../public/data/')));
  });
});
