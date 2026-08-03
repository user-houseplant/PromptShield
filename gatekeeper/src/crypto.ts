/**
 * Encryption and key derivation. Implements `docs/02-MANIFEST-SPEC.md`.
 *
 * No key is ever stored. Every key is derived on demand from the single MASTER_KEY,
 * which removes an entire subsystem — no vault, no key table, no rotation logic.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, createHash } from 'node:crypto';
import { keccak256, concatHex, toHex, type Hex } from 'viem';

/** AES-256-GCM. Authenticated: tampering makes decryption throw rather than return garbage. */
const ALG = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

/** The on-disk / on-IPFS shape of every encrypted object, files and manifest alike. */
export interface Envelope {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string;
  tag: string;
  ct: string;
}

function derive(masterKey: Buffer, info: string): Buffer {
  // HKDF salt is intentionally fixed: MASTER_KEY is already high-entropy, and a
  // per-call random salt would have to be stored, defeating derived-not-stored keys.
  return Buffer.from(hkdfSync('sha256', masterKey, Buffer.from('promptshield/v1'), info, KEY_BYTES));
}

export function masterKeyFromHex(hex: string): Buffer {
  const key = Buffer.from(hex.replace(/^0x/, ''), 'hex');
  if (key.length !== KEY_BYTES) {
    throw new Error(`MASTER_KEY must be ${KEY_BYTES} bytes (${KEY_BYTES * 2} hex chars), got ${key.length}`);
  }
  return key;
}

export const fileKey = (masterKey: Buffer, projectId: Hex, fileId: Hex): Buffer =>
  derive(masterKey, `${projectId}:${fileId}`);

export const manifestKey = (masterKey: Buffer, projectId: Hex): Buffer =>
  derive(masterKey, `${projectId}:manifest`);

export function encrypt(plaintext: Buffer, key: Buffer): Envelope {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALG, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    v: 1,
    alg: 'AES-256-GCM',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

/** Throws on a wrong key or any tampering — never returns partial or garbage output. */
export function decrypt(env: Envelope, key: Buffer): Buffer {
  if (env.v !== 1 || env.alg !== 'AES-256-GCM') {
    throw new Error(`unsupported envelope: v=${env.v} alg=${env.alg}`);
  }
  const decipher = createDecipheriv(ALG, key, Buffer.from(env.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]);
}

export const envelopeToBytes = (env: Envelope): Buffer => Buffer.from(JSON.stringify(env), 'utf8');
export const bytesToEnvelope = (bytes: Buffer): Envelope => JSON.parse(bytes.toString('utf8')) as Envelope;

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** 32 random bytes, generated once per project and never regenerated. */
export const newProjectSalt = (): Hex => toHex(randomBytes(32));

/**
 * Repo-relative, forward slashes, no leading `./` or `/`, no duplicate separators.
 *
 * Without this, `src/a.ts` and `./src/a.ts` hash to different fileIds — the same file
 * would occupy two permission slots and a grant on one would not cover the other.
 */
export function normalizePath(path: string): string {
  const normalized = path
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\//, '');
  if (normalized === '' || normalized.startsWith('../')) {
    throw new Error(`invalid repo-relative path: ${path}`);
  }
  return normalized;
}

/**
 * fileId = keccak256(projectSalt ++ relativePath)
 *
 * Hashes the PATH, not the contents: editing a granted file must not void its
 * permission. The salt is secret, which is what stops anyone from hashing common
 * paths and matching them against the public on-chain IDs.
 *
 * Must stay byte-identical to the contract's expectations — `chain/src/e2e.ts`
 * computes it the same way.
 */
export const computeFileId = (projectSalt: Hex, path: string): Hex =>
  keccak256(concatHex([projectSalt, toHex(normalizePath(path))]));
