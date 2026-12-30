/**
 * The settings backup (P10.2): settings, per-type policies, profiles, value
 * lists, custom terms, own stand-ins and concepts (FB-1.4) in one file, encrypted with a
 * passphrase the user chooses, since the lists hold real values. The key
 * comes from PBKDF2-SHA-256 (600,000 iterations, a random 16-byte salt);
 * the content is AES-GCM 256 with a random 96-bit IV, and the format and
 * KDF parameters are authenticated as additional data. A wrong passphrase
 * or a changed file fails authentication; nothing of the content is
 * readable without the passphrase.
 */

export const BACKUP_FORMAT = 'promptveil-backup/1';
export const CONTENT_FORMAT = 'promptveil-settings/1';
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 10;

/** What a backup holds once decrypted. */
export interface BackupContent {
  readonly format: typeof CONTENT_FORMAT;
  readonly createdAt: number;
  /** Stored settings, field by field (validated again on import). */
  readonly settings: Record<string, unknown>;
  /** The user's rules, as policy.save requests (validated again). */
  readonly rules: readonly Record<string, unknown>[];
  /**
   * The user's concepts (FB-1.4), as concept.save contents (validated
   * again); absent in backups made before concepts existed.
   */
  readonly concepts?: readonly Record<string, unknown>[];
}

export type BackupProblem =
  'short-passphrase' | 'not-a-backup' | 'wrong-passphrase' | 'invalid';

export class BackupError extends Error {
  readonly problem: BackupProblem;

  constructor(problem: BackupProblem) {
    super(problem);
    this.name = 'BackupError';
    this.problem = problem;
  }
}

interface BackupFile {
  format: typeof BACKUP_FORMAT;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  data: string;
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function keyFrom(
  crypto: Crypto,
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** The authenticated header: format and KDF parameters. */
function header(
  file: Pick<BackupFile, 'format' | 'kdf'>,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([
      file.format,
      file.kdf.name,
      file.kdf.hash,
      file.kdf.iterations,
      file.kdf.salt,
    ]),
  );
}

export async function encryptBackup(
  crypto: Crypto,
  content: BackupContent,
  passphrase: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  if (passphrase.length < MIN_PASSPHRASE) {
    throw new BackupError('short-passphrase');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const kdf = {
    name: 'PBKDF2' as const,
    hash: 'SHA-256' as const,
    iterations,
    salt: toBase64(salt),
  };
  const key = await keyFrom(crypto, passphrase, salt, iterations);
  const data = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: header({ format: BACKUP_FORMAT, kdf }),
    },
    key,
    new TextEncoder().encode(JSON.stringify(content)),
  );
  const file: BackupFile = {
    format: BACKUP_FORMAT,
    kdf,
    cipher: { name: 'AES-GCM', iv: toBase64(iv) },
    data: toBase64(new Uint8Array(data)),
  };
  return JSON.stringify(file);
}

function parseFile(text: string): BackupFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupError('not-a-backup');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new BackupError('not-a-backup');
  }
  const file = parsed as Record<string, unknown>;
  const kdf = file.kdf as Record<string, unknown> | undefined;
  const cipher = file.cipher as Record<string, unknown> | undefined;
  if (
    file.format !== BACKUP_FORMAT ||
    typeof kdf !== 'object' ||
    kdf.name !== 'PBKDF2' ||
    kdf.hash !== 'SHA-256' ||
    typeof kdf.iterations !== 'number' ||
    kdf.iterations < 100_000 ||
    kdf.iterations > 10_000_000 ||
    typeof kdf.salt !== 'string' ||
    typeof cipher !== 'object' ||
    cipher.name !== 'AES-GCM' ||
    typeof cipher.iv !== 'string' ||
    typeof file.data !== 'string'
  ) {
    throw new BackupError('not-a-backup');
  }
  return file as unknown as BackupFile;
}

export async function decryptBackup(
  crypto: Crypto,
  text: string,
  passphrase: string,
): Promise<BackupContent> {
  const file = parseFile(text);
  let plain: ArrayBuffer;
  try {
    const key = await keyFrom(
      crypto,
      passphrase,
      fromBase64(file.kdf.salt),
      file.kdf.iterations,
    );
    plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64(file.cipher.iv),
        additionalData: header(file),
      },
      key,
      fromBase64(file.data),
    );
  } catch {
    // Authentication failed: a wrong passphrase or a changed file.
    throw new BackupError('wrong-passphrase');
  }
  let content: unknown;
  try {
    content = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new BackupError('invalid');
  }
  if (
    typeof content !== 'object' ||
    content === null ||
    (content as Record<string, unknown>).format !== CONTENT_FORMAT ||
    typeof (content as Record<string, unknown>).settings !== 'object' ||
    !Array.isArray((content as Record<string, unknown>).rules) ||
    !(
      (content as Record<string, unknown>).concepts === undefined ||
      Array.isArray((content as Record<string, unknown>).concepts)
    )
  ) {
    throw new BackupError('invalid');
  }
  return content as BackupContent;
}
