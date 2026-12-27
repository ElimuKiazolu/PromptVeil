import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BackupError,
  CONTENT_FORMAT,
  decryptBackup,
  encryptBackup,
  type BackupContent,
} from '@/src/core/backup/backup.ts';

const crypto = webcrypto as unknown as Crypto;
// Fewer iterations keep the test fast; the format stores the count.
const FAST = 100_000;

const CONTENT: BackupContent = {
  format: CONTENT_FORMAT,
  createdAt: 1,
  settings: { mode: 'auto', retentionDays: 30 },
  rules: [
    {
      list: 'always_mask',
      type: 'CUSTOM',
      value: 'Project Falcon',
    },
  ],
};

const problem = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof BackupError ? error.problem : 'other';
  }
};

describe('settings backup', () => {
  it('round-trips with the passphrase', async () => {
    const file = await encryptBackup(
      crypto,
      CONTENT,
      'correct horse battery',
      FAST,
    );
    expect(await decryptBackup(crypto, file, 'correct horse battery')).toEqual(
      CONTENT,
    );
  });

  it('holds nothing readable without the passphrase', async () => {
    const file = await encryptBackup(
      crypto,
      CONTENT,
      'correct horse battery',
      FAST,
    );
    expect(file).not.toContain('Falcon');
    expect(file).not.toContain('retentionDays');
    expect(JSON.parse(file)).toMatchObject({
      format: 'promptveil-backup/1',
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: FAST },
      cipher: { name: 'AES-GCM' },
    });
  });

  it('rejects a wrong passphrase and a changed file', async () => {
    const file = await encryptBackup(
      crypto,
      CONTENT,
      'correct horse battery',
      FAST,
    );
    expect(
      await problem(decryptBackup(crypto, file, 'wrong horse battery')),
    ).toBe('wrong-passphrase');
    const changed = JSON.parse(file) as { kdf: { iterations: number } };
    changed.kdf.iterations = FAST + 1;
    expect(
      await problem(
        decryptBackup(crypto, JSON.stringify(changed), 'correct horse battery'),
      ),
    ).toBe('wrong-passphrase');
  });

  it('refuses short passphrases and files that are not backups', async () => {
    expect(await problem(encryptBackup(crypto, CONTENT, 'short', FAST))).toBe(
      'short-passphrase',
    );
    expect(
      await problem(decryptBackup(crypto, '{"a":1}', 'correct horse battery')),
    ).toBe('not-a-backup');
    expect(
      await problem(decryptBackup(crypto, 'not json', 'correct horse battery')),
    ).toBe('not-a-backup');
  });

  it('uses a fresh salt and IV each time', async () => {
    const a = JSON.parse(
      await encryptBackup(crypto, CONTENT, 'correct horse battery', FAST),
    ) as Record<string, Record<string, string>>;
    const b = JSON.parse(
      await encryptBackup(crypto, CONTENT, 'correct horse battery', FAST),
    ) as Record<string, Record<string, string>>;
    expect(a.kdf?.salt).not.toBe(b.kdf?.salt);
    expect(a.cipher?.iv).not.toBe(b.cipher?.iv);
  });
});
