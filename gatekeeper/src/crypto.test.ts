/**
 * The test list in `docs/02-MANIFEST-SPEC.md`, verbatim.
 *
 * These are the invariants the whole product leans on: that tampering fails loudly,
 * that path normalization is stable, and that regenerating a salt is detectable.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { toHex, type Hex, type Address } from 'viem';

import {
  encrypt,
  decrypt,
  envelopeToBytes,
  bytesToEnvelope,
  computeFileId,
  normalizePath,
  fileKey,
  manifestKey,
  masterKeyFromHex,
  newProjectSalt,
  sha256Hex,
} from './crypto.js';
import { LocalStorage, IntegrityError } from './storage.js';
import { buildManifest, putManifest, getManifest, readFileFromManifest } from './manifest.js';

const MASTER = masterKeyFromHex(randomBytes(32).toString('hex'));
const PROJECT: Hex = '0x1111111111111111111111111111111111111111111111111111111111111111';
const OWNER: Address = '0xF2DB7B9D89861644a4ae1C4e81B19bDa0C972B0E';

const tmp = () => mkdtemp(join(tmpdir(), 'promptshield-'));

describe('encryption', () => {
  test('round trip returns identical bytes', () => {
    const key = fileKey(MASTER, PROJECT, '0xabc' as Hex);
    const plaintext = Buffer.from('const SECRET = "hunter2";\n');
    assert.deepEqual(decrypt(encrypt(plaintext, key), key), plaintext);
  });

  test('tampered ciphertext throws rather than returning garbage', () => {
    const key = fileKey(MASTER, PROJECT, '0xabc' as Hex);
    const env = encrypt(Buffer.from('sensitive'), key);

    const ct = Buffer.from(env.ct, 'base64');
    ct[0] ^= 0xff;
    assert.throws(() => decrypt({ ...env, ct: ct.toString('base64') }, key));
  });

  test('wrong key throws', () => {
    const env = encrypt(Buffer.from('sensitive'), fileKey(MASTER, PROJECT, '0xaaa' as Hex));
    assert.throws(() => decrypt(env, fileKey(MASTER, PROJECT, '0xbbb' as Hex)));
  });

  test('derived keys are deterministic but distinct per file and per purpose', () => {
    const a = fileKey(MASTER, PROJECT, '0xaaa' as Hex);
    assert.deepEqual(a, fileKey(MASTER, PROJECT, '0xaaa' as Hex), 'same inputs must derive the same key');
    assert.notDeepEqual(a, fileKey(MASTER, PROJECT, '0xbbb' as Hex));
    assert.notDeepEqual(a, manifestKey(MASTER, PROJECT));
  });
});

describe('fileId', () => {
  const salt = newProjectSalt();

  test('./src/a.ts and src/a.ts yield the same fileId', () => {
    assert.equal(computeFileId(salt, './src/a.ts'), computeFileId(salt, 'src/a.ts'));
    assert.equal(computeFileId(salt, 'src//a.ts'), computeFileId(salt, 'src/a.ts'));
    assert.equal(computeFileId(salt, 'src\\a.ts'), computeFileId(salt, 'src/a.ts'));
  });

  test('same path and salt is stable across calls', () => {
    assert.equal(computeFileId(salt, 'src/auth/login.ts'), computeFileId(salt, 'src/auth/login.ts'));
  });

  test('a different salt yields a different fileId — regenerating it voids every grant', () => {
    assert.notEqual(computeFileId(salt, 'src/auth/login.ts'), computeFileId(newProjectSalt(), 'src/auth/login.ts'));
  });

  test('different paths yield different fileIds', () => {
    assert.notEqual(computeFileId(salt, 'src/auth/login.ts'), computeFileId(salt, '.env'));
  });

  test('escaping the project root is rejected', () => {
    assert.throws(() => normalizePath('../../etc/passwd'));
    assert.throws(() => normalizePath(''));
  });
});

describe('storage', () => {
  test('put then get round-trips, and identical bytes share a cid', async () => {
    const dir = await tmp();
    try {
      const store = new LocalStorage(dir);
      const bytes = Buffer.from('encrypted blob');
      const cid = await store.put(bytes);
      assert.deepEqual(await store.get(cid), bytes);
      assert.equal(await store.put(bytes), cid, 'content addressing must be stable');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a blob that no longer matches its cid is rejected', async () => {
    const dir = await tmp();
    try {
      const store = new LocalStorage(dir);
      const cid = await store.put(Buffer.from('original'));
      await writeFile(join(dir, cid), Buffer.from('swapped out'));
      await assert.rejects(() => store.get(cid), IntegrityError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('manifest', () => {
  async function fixture() {
    const root = await tmp();
    const store = await tmp();
    await writeFile(join(root, '.env'), 'STRIPE_KEY=sk_demo_dont_leak_me\n');
    await mkdtemp(join(root, 'x')); // ensure nested dirs are walked
    return { root, storage: new LocalStorage(store), cleanup: () => Promise.all([rm(root, { recursive: true, force: true }), rm(store, { recursive: true, force: true })]) };
  }

  test('manifest round-trips through encryption and storage', async () => {
    const { root, storage, cleanup } = await fixture();
    try {
      const manifest = await buildManifest({
        root,
        projectId: PROJECT,
        projectName: 'demo',
        owner: OWNER,
        masterKey: MASTER,
        storage,
      });
      const cid = await putManifest(manifest, MASTER, storage);
      assert.deepEqual(await getManifest(cid, PROJECT, MASTER, storage), manifest);
    } finally {
      await cleanup();
    }
  });

  test('the stored manifest is not readable without the key', async () => {
    const { root, storage, cleanup } = await fixture();
    try {
      const manifest = await buildManifest({
        root,
        projectId: PROJECT,
        projectName: 'demo',
        owner: OWNER,
        masterKey: MASTER,
        storage,
      });
      const raw = await storage.get(await putManifest(manifest, MASTER, storage));
      assert.doesNotMatch(raw.toString('utf8'), /\.env/, 'filenames must not be visible in the stored manifest');
    } finally {
      await cleanup();
    }
  });

  test('reading a file returns plaintext, and .env is ingested rather than skipped', async () => {
    const { root, storage, cleanup } = await fixture();
    try {
      const manifest = await buildManifest({
        root,
        projectId: PROJECT,
        projectName: 'demo',
        owner: OWNER,
        masterKey: MASTER,
        storage,
      });
      assert.ok(
        manifest.files.some((f) => f.path === '.env'),
        '.env must be in the manifest — the demo denies it, it does not hide it',
      );
      const { plaintext } = await readFileFromManifest(manifest, '.env', MASTER, storage);
      assert.match(plaintext.toString('utf8'), /sk_demo_dont_leak_me/);
    } finally {
      await cleanup();
    }
  });

  test('re-ingesting with the same salt keeps fileIds stable, so grants survive edits', async () => {
    const { root, storage, cleanup } = await fixture();
    try {
      const base = {
        root,
        projectId: PROJECT,
        projectName: 'demo',
        owner: OWNER,
        masterKey: MASTER,
        storage,
      };
      const first = await buildManifest(base);
      await writeFile(join(root, '.env'), 'STRIPE_KEY=rotated_value\n');
      const second = await buildManifest({ ...base, existingSalt: first.projectSalt });

      const idOf = (m: typeof first) => m.files.find((f) => f.path === '.env')!;
      assert.equal(idOf(second).fileId, idOf(first).fileId, 'fileId must survive a content change');
      assert.notEqual(idOf(second).cid, idOf(first).cid, 'but the blob itself must change');
    } finally {
      await cleanup();
    }
  });

  test('envelope serialization is lossless', () => {
    const key = fileKey(MASTER, PROJECT, '0xabc' as Hex);
    const env = encrypt(Buffer.from('payload'), key);
    assert.deepEqual(decrypt(bytesToEnvelope(envelopeToBytes(env)), key), Buffer.from('payload'));
    assert.equal(sha256Hex(envelopeToBytes(env)).length, 64);
  });

  test('MASTER_KEY of the wrong length is rejected at load', () => {
    assert.throws(() => masterKeyFromHex('abcd'), /32 bytes/);
    assert.doesNotThrow(() => masterKeyFromHex(toHex(randomBytes(32))));
  });
});
