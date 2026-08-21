/**
 * Content-addressed storage. Implements the pluggable backend in `docs/02-MANIFEST-SPEC.md`.
 *
 * Two implementations behind one interface:
 *   local — a disk folder, cid = sha256 hex. No accounts, no network, works offline.
 *   ipfs  — Pinata, with the local store used as a write-through cache.
 *
 * The interface exists because storage location is not PromptShield's value. Public
 * IPFS is permanent and undeletable, so an enterprise would plug in their own
 * infrastructure here while the permission layer stays identical.
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sha256Hex } from './crypto.js';

export interface Storage {
  readonly kind: string;
  put(bytes: Buffer): Promise<string>;
  get(cid: string): Promise<Buffer>;
}

/** Thrown when fetched bytes do not match the CID they were requested under. */
export class IntegrityError extends Error {
  constructor(cid: string, actual: string) {
    super(`integrity check failed: requested ${cid}, received content hashing to ${actual}`);
    this.name = 'IntegrityError';
  }
}

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

export class LocalStorage implements Storage {
  readonly kind = 'local';
  constructor(private readonly dir: string) {}

  /** Where this store writes. Needed by caches that key by something else. */
  get directory() {
    return this.dir;
  }

  private path(cid: string) {
    // CIDs are hex digests we produced, but this is a filesystem path — reject
    // anything that isn't a bare hex string rather than trusting the caller.
    if (!/^[0-9a-f]{64}$/.test(cid)) throw new Error(`malformed local cid: ${cid}`);
    return join(this.dir, cid);
  }

  /**
   * Read by name, skipping the content-address check.
   *
   * Only for the IPFS cache, whose entries are keyed by a hash of the *CID* rather
   * than a hash of the content — so `get`'s check compares two unrelated digests and
   * can never pass. Tampering is still caught: these bytes are AES-GCM ciphertext and
   * decryption fails if they changed.
   */
  async getUnverified(name: string): Promise<Buffer> {
    return readFile(this.path(name));
  }

  async put(bytes: Buffer): Promise<string> {
    const cid = sha256Hex(bytes);
    await mkdir(this.dir, { recursive: true });
    const path = this.path(cid);
    // Content-addressed: identical bytes yield an identical path, so a rewrite is a no-op.
    if (!(await exists(path))) await writeFile(path, bytes);
    return cid;
  }

  async get(cid: string): Promise<Buffer> {
    const bytes = await readFile(this.path(cid));
    const actual = sha256Hex(bytes);
    if (actual !== cid) throw new IntegrityError(cid, actual);
    return bytes;
  }
}

/**
 * Pinata-backed IPFS with the local store in front as a write-through cache.
 *
 * The cache is not just a speed optimization — public gateways are slow and moody,
 * and a cached blob is what keeps a demo alive when conference wifi dies.
 */
export class IpfsStorage implements Storage {
  readonly kind = 'ipfs';
  constructor(
    private readonly jwt: string,
    private readonly gateway: string,
    private readonly cache: LocalStorage,
  ) {}

  async put(bytes: Buffer): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), 'blob');
    const res = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.jwt}` },
      body: form,
    });
    if (!res.ok) throw new Error(`pinata upload failed: ${res.status} ${await res.text()}`);
    const { IpfsHash } = (await res.json()) as { IpfsHash: string };
    await this.cacheWrite(IpfsHash, bytes);
    return IpfsHash;
  }

  async get(cid: string): Promise<Buffer> {
    const cached = await this.cacheRead(cid);
    if (cached) return cached;

    const res = await fetch(`${this.gateway.replace(/\/$/, '')}/${cid}`);
    if (!res.ok) throw new Error(`ipfs fetch failed for ${cid}: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    await this.cacheWrite(cid, bytes);
    return bytes;
  }

  // IPFS CIDs are not our sha256 digests, so the cache is keyed by a hash OF the cid.
  private cacheKey = (cid: string) => sha256Hex(Buffer.from(cid, 'utf8'));

  private async cacheRead(cid: string): Promise<Buffer | null> {
    try {
      // Deliberately NOT cache.get: that verifies sha256(content) against the
      // filename, and this cache names files after the CID instead. Routing through
      // it made every cached read throw and silently fall through to the network.
      return await this.cache.getUnverified(this.cacheKey(cid));
    } catch {
      return null;
    }
  }

  private async cacheWrite(cid: string, bytes: Buffer): Promise<void> {
    // Best-effort: a cache failure must never fail the actual operation.
    try {
      const dir = this.cache.directory;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, this.cacheKey(cid)), bytes);
    } catch {
      /* ignore */
    }
  }
}

export function makeStorage(env: NodeJS.ProcessEnv = process.env): Storage {
  const cacheDir = resolve(env.IPFS_CACHE_DIR || './.cache/ipfs');
  const local = new LocalStorage(cacheDir);
  if ((env.STORAGE_BACKEND || 'local') === 'local') return local;

  if (!env.PINATA_JWT) throw new Error('STORAGE_BACKEND=ipfs but PINATA_JWT is unset');
  return new IpfsStorage(env.PINATA_JWT, env.IPFS_GATEWAY_URL || 'https://gateway.pinata.cloud/ipfs/', local);
}
