import { describe, expect, it } from 'vitest';
import {
  extendNameSpans,
  joinSurnames,
  personsReadAsOrgs,
} from '@/src/core/detect/names/fix-spans.ts';
import type { Detection } from '@/src/shared/entities.ts';

// Fictional names; "will" and "rose" are names and ordinary words.
const GIVEN = new Set([
  'imogen',
  'priya',
  'will',
  'rose',
  'morgan',
  'kai',
  'hope',
]);
const FAMILY = new Set(['thackeray', 'venkataraman', 'stanley', 'brennan']);
const ORDINARY = new Set(['will', 'rose', 'plan', 'rota', 'hope']);
const names = {
  isGiven: (word: string) => GIVEN.has(word),
  isFamily: (word: string) => FAMILY.has(word),
  isOrdinary: (word: string) => ORDINARY.has(word),
};
const orgs = {
  hasOrgWords: (value: string) =>
    /\b(Ltd|Foundation|Bank|Trust)\b/u.test(value),
  isPublicOrg: (value: string) =>
    value === 'Morgan Stanley' || value === 'Morgan',
};

function found(
  text: string,
  value: string,
  type: Detection['type'],
  source: Detection['source'] = 'ner',
): Detection {
  const start = text.indexOf(value);
  return {
    type,
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.9,
    validated: false,
    source,
    status: 'confirmed',
    alternatives: [],
  };
}

describe('a person read as an organisation (D)', () => {
  it('becomes a person when it is a given and a family name', () => {
    const text = 'Imogen Thackeray, who works at Corvane, called.';
    const [fixed] = personsReadAsOrgs(
      text,
      [found(text, 'Imogen Thackeray', 'ORG')],
      names,
      orgs,
    );
    expect(fixed?.type).toBe('PERSON');
  });

  it('takes a rare surname the lists do not know, and the given name the model left out', () => {
    const text = 'Please plan the rota with Imogen Pfannerwick today.';
    const [fixed] = personsReadAsOrgs(
      text,
      [found(text, 'Pfannerwick', 'ORG')],
      names,
      orgs,
    );
    expect(fixed).toMatchObject({
      type: 'PERSON',
      value: 'Imogen Pfannerwick',
    });
    // An ordinary first word or a known non-name last word: not a person.
    for (const [sentence, value] of [
      ['Ask Will Pfannerwick today.', 'Will Pfannerwick'],
      ['Ask Imogen Plan today.', 'Imogen Plan'],
    ] as const) {
      const [kept] = personsReadAsOrgs(
        sentence,
        [found(sentence, value, 'ORG')],
        names,
        orgs,
      );
      expect(kept?.type, value).toBe('ORG');
    }
  });

  it('stays an organisation with an org word, "&", a public listing, capitals or another source', () => {
    for (const [text, value, source] of [
      ['Ask Kai Brennan Ltd today.', 'Kai Brennan Ltd', 'ner'],
      ['Ask Morgan Stanley today.', 'Morgan Stanley', 'ner'],
      ['Ask Kai & Brennan today.', 'Kai & Brennan', 'ner'],
      ['Ask KAI BRENNAN today.', 'KAI BRENNAN', 'ner'],
      ['Ask Kai Brennan today.', 'Kai Brennan', 'carried'],
    ] as const) {
      const [fixed] = personsReadAsOrgs(
        text,
        [found(text, value, 'ORG', source)],
        names,
        orgs,
      );
      expect(fixed?.type, value).toBe('ORG');
    }
  });
});

describe('a lone first name read as an organisation (E)', () => {
  it('becomes a person, ordinary words included', () => {
    for (const [text, value] of [
      ['Ask Imogen about it', 'Imogen'],
      ['Ask Hope about it', 'Hope'],
    ] as const) {
      const [fixed] = personsReadAsOrgs(
        text,
        [found(text, value, 'ORG')],
        names,
        orgs,
      );
      expect(fixed, value).toMatchObject({ type: 'PERSON', value });
    }
  });

  it('stays an organisation when something marks one', () => {
    for (const [text, value] of [
      ['Ask Hope Trust about it', 'Hope'],
      ['She works at Hope now.', 'Hope'],
      ['Ask the Hope team.', 'Hope'],
      ['Ask Morgan about it', 'Morgan'],
      ['Ask HOPE about it', 'HOPE'],
      ['Ask Corvane about it', 'Corvane'],
    ] as const) {
      const [fixed] = personsReadAsOrgs(
        text,
        [found(text, value, 'ORG')],
        names,
        orgs,
      );
      expect(fixed?.type, text).toBe('ORG');
    }
    const text = 'Ask Imogen about it';
    const [carried] = personsReadAsOrgs(
      text,
      [found(text, 'Imogen', 'ORG', 'carried')],
      names,
      orgs,
    );
    expect(carried?.type).toBe('ORG');
  });
});

describe('a partial name (C)', () => {
  it('grows over neighbouring name words the model missed', () => {
    const text = 'Please plan the rota with Imogen Thackeray today.';
    const [fixed] = extendNameSpans(
      text,
      [found(text, 'Thackeray', 'PERSON')],
      names,
    );
    expect(fixed?.value).toBe('Imogen Thackeray');
  });

  it('does not grow over ordinary words, other detections, other case or glued words', () => {
    const cases: [string, string][] = [
      ['Will Thackeray called.', 'Thackeray'],
      ['Ask Rose Thackeray.', 'Thackeray'],
      ['with imogen Thackeray today', 'Thackeray'],
      ['with Imogen-Thackeray today', 'Thackeray'],
    ];
    for (const [text, value] of cases) {
      const [fixed] = extendNameSpans(
        text,
        [found(text, value, 'PERSON')],
        names,
      );
      expect(fixed?.value, text).toBe(value);
    }
    const text = 'Priya Venkataraman Imogen Thackeray';
    const result = extendNameSpans(
      text,
      [
        found(text, 'Venkataraman', 'PERSON'),
        found(text, 'Imogen Thackeray', 'PERSON'),
      ],
      names,
    );
    expect(result.map((detection) => detection.value)).toEqual([
      'Priya Venkataraman',
      'Imogen Thackeray',
    ]);
  });

  it('grows a lower-case span (found after a cue) over lower-case name words only', () => {
    const text = 'please email my colleague imogen thackeray about it';
    const [fixed] = extendNameSpans(
      text,
      [found(text, 'thackeray', 'PERSON', 'dictionary')],
      names,
    );
    expect(fixed?.value).toBe('imogen thackeray');
  });
});

describe('a first name and a surname found apart (F)', () => {
  const ONBOARDING =
    'Please draft a short note to Priya Venkataraman (priya.v@example.com) about Friday.';

  it('joins a given name and the surname the model read as an organisation', () => {
    const fixed = joinSurnames(
      ONBOARDING,
      [
        found(ONBOARDING, 'Priya', 'PERSON'),
        found(ONBOARDING, 'Venkataraman', 'ORG'),
      ],
      names,
      orgs,
    );
    expect(fixed).toHaveLength(1);
    expect(fixed[0]).toMatchObject({
      type: 'PERSON',
      value: 'Priya Venkataraman',
      start: ONBOARDING.indexOf('Priya'),
      end: ONBOARDING.indexOf(' (priya'),
    });
  });

  it('takes a surname-like word no list knows, found or not', () => {
    const text = 'Thank Imogen Pfannerwick for the plan.';
    const fromOrg = joinSurnames(
      text,
      [found(text, 'Imogen', 'PERSON'), found(text, 'Pfannerwick', 'ORG')],
      names,
      orgs,
    );
    expect(fromOrg.map((d) => d.value)).toEqual(['Imogen Pfannerwick']);
    const undetected = joinSurnames(
      text,
      [found(text, 'Imogen', 'PERSON', 'dictionary')],
      names,
      orgs,
    );
    expect(undetected.map((d) => [d.type, d.value])).toEqual([
      ['PERSON', 'Imogen Pfannerwick'],
    ]);
  });

  it('keeps an organisation, an ordinary word, another type and a lower-case word apart', () => {
    const cases: [string, Detection[]][] = [
      // An organisation word: a firm named after its founder.
      [
        'Ask Priya Venkataraman Ltd about it.',
        [
          found('Ask Priya Venkataraman Ltd about it.', 'Priya', 'PERSON'),
          found(
            'Ask Priya Venkataraman Ltd about it.',
            'Venkataraman Ltd',
            'ORG',
          ),
        ],
      ],
      // The public organisation list.
      [
        'Morgan Stanley called.',
        [
          found('Morgan Stanley called.', 'Morgan', 'PERSON'),
          found('Morgan Stanley called.', 'Stanley', 'ORG'),
        ],
      ],
      // An ordinary word after the name.
      ['Tell Priya Plan B.', [found('Tell Priya Plan B.', 'Priya', 'PERSON')]],
      // Another given name: two people, not one.
      [
        'Priya Imogen and Kai',
        [found('Priya Imogen and Kai', 'Priya', 'PERSON')],
      ],
      // Not written like a name.
      [
        'Priya venkataraman and PFANNERWICK',
        [found('Priya venkataraman and PFANNERWICK', 'Priya', 'PERSON')],
      ],
      // A word in capitals.
      ['Priya PFANNERWICK', [found('Priya PFANNERWICK', 'Priya', 'PERSON')]],
      // Punctuation between.
      [
        'Priya, Venkataraman',
        [
          found('Priya, Venkataraman', 'Priya', 'PERSON'),
          found('Priya, Venkataraman', 'Venkataraman', 'ORG'),
        ],
      ],
    ];
    for (const [text, detections] of cases) {
      expect(joinSurnames(text, detections, names, orgs)).toEqual(detections);
    }
  });

  it('never takes over a detection of another type or source', () => {
    const text = 'Priya Venkataraman';
    const custom = found(text, 'Venkataraman', 'CUSTOM', 'custom');
    const fromRules = found(text, 'Venkataraman', 'ORG', 'rule');
    for (const other of [custom, fromRules]) {
      const detections = [found(text, 'Priya', 'PERSON'), other];
      expect(joinSurnames(text, detections, names, orgs)).toEqual(detections);
    }
  });

  it('needs a given name as the last word of the person', () => {
    const text = 'Thackeray Venkataraman';
    const detections = [
      found(text, 'Thackeray', 'PERSON'),
      found(text, 'Venkataraman', 'ORG'),
    ];
    expect(joinSurnames(text, detections, names, orgs)).toEqual(detections);
  });
});
