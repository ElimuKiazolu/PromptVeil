import { describe, expect, it } from 'vitest';
import { hasPersonCue } from '@/src/core/detect/names/person-cue.ts';

const cue = (text: string, word: string): boolean => {
  const start = text.indexOf(word);
  return hasPersonCue(text, start, start + word.length);
};

describe('person cues', () => {
  it('are a cue word directly before or a possessive directly after', () => {
    for (const before of [
      'call',
      'Ask',
      'TELL',
      'email',
      'message',
      'meet',
      'thank',
      'cc',
      'remind',
      'Ping',
      'text',
      'invite',
      'introduce',
      'congratulate',
    ]) {
      expect(cue(`${before} Mark now`, 'Mark')).toBe(true);
    }
    expect(cue('cc: Mark', 'Mark')).toBe(true);
    expect(cue("Mark's notes", 'Mark')).toBe(true);
    expect(cue('Mark’s notes', 'Mark')).toBe(true);
  });

  it('are nothing else', () => {
    expect(cue('Mark the date', 'Mark')).toBe(false);
    expect(cue('Reminder Mark', 'Mark')).toBe(false);
    expect(cue('contexts Mark', 'Mark')).toBe(false);
    expect(cue('Recall Mark', 'Mark')).toBe(false);
    expect(cue('call the Mark', 'Mark')).toBe(false);
    expect(cue('call\nMark', 'Mark')).toBe(false);
    expect(cue('callMark', 'Mark')).toBe(false);
    expect(cue('3call Mark', 'Mark')).toBe(false);
    expect(cue("Mark'sy", 'Mark')).toBe(false);
    expect(cue('Mark', 'Mark')).toBe(false);
  });
});
