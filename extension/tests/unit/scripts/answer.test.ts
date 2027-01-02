import { describe, expect, it } from 'vitest';
import { TASKS_SHA256 } from '@/scripts/answer/config.ts';
import {
  parseGrades,
  restoreTags,
  standInsOf,
  standInVisible,
} from '@/scripts/answer/scoring.ts';
import { buildTasks, taskFile, TASK_KINDS } from '@/scripts/answer/tasks.ts';

const tasks = buildTasks();
const byId = (id: string) => {
  const task = tasks.find((t) => t.id === id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('answer-quality task set', () => {
  it('is 210 tasks, 30 per kind, with the pinned hash', () => {
    expect(tasks).toHaveLength(210);
    for (const kind of TASK_KINDS) {
      expect(tasks.filter((t) => t.kind === kind)).toHaveLength(30);
    }
    expect(new Set(tasks.map((t) => t.id)).size).toBe(210);
    expect(taskFile(tasks).sha256).toBe(TASKS_SHA256);
  });

  it('puts every value in the prompt and none in the baselines', () => {
    for (const task of tasks) {
      for (const value of task.values) {
        expect(task.prompt).toContain(value.value);
        expect(task.tags).not.toContain(value.value);
        expect(task.deletion).not.toContain(value.value);
        expect(task.tags).toContain(value.tag);
      }
      expect(task.deletion).not.toMatch(/ {2}|\[|\]/);
    }
  });

  it('gives a first name the tag of the full name', () => {
    const task = byId('summary-1-01');
    const name2 = task.values.find((v) => v.slot === 'name2');
    const first2 = task.values.find((v) => v.slot === 'first2');
    expect(first2?.tag).toBe(name2?.tag);
    expect(name2?.value.startsWith(first2?.value ?? '?')).toBe(true);
  });

  it('uses only fictional or test values', () => {
    for (const task of tasks) {
      for (const value of task.values) {
        if (value.slot === 'email') {
          expect(value.value).toMatch(/@example\.com$/);
        }
        if (value.slot === 'card') {
          expect(['4111 1111 1111 1111', '3700 000000 00002']).toContain(
            value.value,
          );
        }
      }
    }
  });
});

describe('restoreTags', () => {
  it('puts the real values back, the full name for a person', () => {
    const task = byId('summary-1-01');
    const name2 = task.values.find((v) => v.slot === 'name2');
    const tag = name2?.tag ?? '?';
    const answer = `Call ${tag.slice(1, -1)} or ${tag}'s office; ${task.values.find((v) => v.slot === 'email')?.tag ?? ''}.`;
    const restored = restoreTags(task, answer);
    expect(restored).not.toMatch(/PERSON_|EMAIL_/);
    expect(restored).toContain(`${name2?.value ?? '?'}'s office`);
  });

  it('leaves an unknown placeholder as it is', () => {
    const task = byId('email-1-01');
    expect(restoreTags(task, 'See [PHONE_9].')).toBe('See [PHONE_9].');
  });
});

describe('standInsOf', () => {
  it('reads each full value’s stand-in from the masked prompt', () => {
    const task = byId('email-1-01');
    let masked = task.prompt;
    const standIns = new Map<string, string>();
    task.values.forEach((value, i) => {
      const standIn = `S${i.toString()}x stand-in`;
      standIns.set(value.value, standIn);
      masked = masked.replace(value.value, standIn);
    });
    expect(standInsOf(task, masked)).toEqual(standIns);
  });

  it('is null when the masked prompt does not follow the template', () => {
    expect(standInsOf(byId('email-1-01'), 'something else')).toBeNull();
  });
});

describe('standInVisible', () => {
  it('finds a whole stand-in in any spacing', () => {
    expect(
      standInVisible('Call 07400 111 222.', '07400 999888', '07400 111222'),
    ).toBe(true);
  });

  it('finds a street line without its town and postcode', () => {
    expect(
      standInVisible(
        'Subject: boiler at 51 Wheatley Lane',
        '60 Kestrel Lane, Sheffield S11 1AB',
        '51 Wheatley Lane, Sheffield O05 9QE',
      ),
    ).toBe(true);
  });

  it('finds one part of a name, as a whole word only', () => {
    const real = 'Siobhan Jaworski';
    const standIn = 'Walentyn Szatkowski';
    expect(standInVisible('Dear Walentyn,', real, standIn)).toBe(true);
    expect(standInVisible('Dear Walentynka,', real, standIn)).toBe(false);
    expect(standInVisible('Dear Siobhan Jaworski,', real, standIn)).toBe(false);
  });

  it('ignores a name part the real value shares', () => {
    expect(
      standInVisible('Dear Amelia,', 'Amelia Hollis', 'Amelia Norcross'),
    ).toBe(false);
  });
});

describe('parseGrades', () => {
  const labels = ['A', 'B', 'C'];
  it('reads one integer grade per label, in or out of a code fence', () => {
    expect(parseGrades('{"A": 7, "B": 3, "C": 10}', labels)).toEqual({
      A: 7,
      B: 3,
      C: 10,
    });
    expect(parseGrades('```json\n{"A":1,"B":2,"C":3}\n```', labels)).toEqual({
      A: 1,
      B: 2,
      C: 3,
    });
  });

  it('refuses missing, extra, fractional or out-of-range grades', () => {
    for (const text of [
      '{"A": 7, "B": 3}',
      '{"A": 7, "B": 3, "C": 4, "D": 5}',
      '{"A": 7.5, "B": 3, "C": 4}',
      '{"A": 0, "B": 3, "C": 4}',
      '{"A": 11, "B": 3, "C": 4}',
      '{"A": "7", "B": 3, "C": 4}',
      'A: 7, B: 3, C: 4',
      '[7, 3, 4]',
    ]) {
      expect(parseGrades(text, labels)).toBeNull();
    }
  });
});
