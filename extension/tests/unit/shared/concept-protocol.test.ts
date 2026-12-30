import { describe, expect, it } from 'vitest';
import {
  CONCEPT_PROTOCOL,
  isConceptNotice,
  isNewConcept,
} from '@/src/shared/concept-protocol.ts';

/** A fictional concept. */
const CONCEPT = {
  label: 'health',
  description: 'My own health.',
  keywords: ['biopsy'],
  examples: [],
  action: 'mask',
  standIn: '[a private health matter]',
  profile: null,
};

describe('the concept protocol (FB-1.4)', () => {
  it('accepts a well-formed concept and refuses others', () => {
    expect(isNewConcept(CONCEPT)).toBe(true);
    expect(isNewConcept({ ...CONCEPT, label: '' })).toBe(false);
    expect(isNewConcept({ ...CONCEPT, action: 'shred' })).toBe(false);
    expect(isNewConcept({ ...CONCEPT, keywords: [3] })).toBe(false);
    expect(isNewConcept({ ...CONCEPT, profile: 'Work Profile' })).toBe(false);
    expect(isNewConcept({ ...CONCEPT, standIn: 'x'.repeat(121) })).toBe(false);
  });

  it('checks save requests and list replies', () => {
    const save = CONCEPT_PROTOCOL['concept.save'];
    expect(save.request({ concept: CONCEPT })).toBe(true);
    expect(save.request({ concept: CONCEPT, id: 'not an id' })).toBe(false);
    const list = CONCEPT_PROTOCOL['concept.list'];
    expect(
      list.response({
        status: 'ok',
        concepts: [
          {
            ...CONCEPT,
            id: '0b0b0b0b-0000-4000-8000-000000000000',
            createdAt: 1,
          },
        ],
        failed: 0,
      }),
    ).toBe(true);
    expect(
      list.response({ status: 'ok', concepts: [CONCEPT], failed: 0 }),
    ).toBe(false);
    expect(list.response({ status: 'error', code: 'invalid' })).toBe(true);
  });

  it('recognises the change notice', () => {
    expect(isConceptNotice({ name: 'concept.changed' })).toBe(true);
    expect(isConceptNotice({ name: 'policy.changed' })).toBe(false);
  });
});
