/**
 * Manifest construction — the map from human paths to encrypted blobs.
 * Implements `docs/02-MANIFEST-SPEC.md`.
 *
 * The manifest is itself encrypted before upload; only its CID goes on-chain. In
 * plaintext it would expose the full directory structure, which for a project about
 * protecting proprietary code is an own goal.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Address, Hex } from 'viem';
import {
  computeFileId,
  encrypt,
  decrypt,
  envelopeToBytes,
  bytesToEnvelope,
  fileKey,
  manifestKey,
  normalizePath,
  newProjectSalt,
  sha256Hex,
} from './crypto.js';
import type { Storage } from './storage.js';

export interface ManifestEntry {
  path: string;
  fileId: Hex;
  cid: string;
  size: number;
  /** sha256 of the CIPHERTEXT blob — checked after fetch to prove nothing was swapped. */
  sha256: string;
}

export interface Manifest {
  v: 1;
  projectId: Hex;
  projectName: string;
  owner: Address;
  projectSalt: Hex;
  createdAt: number;
  updatedAt: number;
  files: ManifestEntry[];
}

/**
 * Directories and files never ingested.
 *
 * Deliberately NOT `.gitignore`-driven: that would exclude `.env`, which must be in
 * the manifest so the demo can show a valid grant still being denied it.
 */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'build', '.next', '.cache']);
const MAX_FILE_BYTES = 1024 * 1024;

export async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  async function recurse(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await recurse(full);
      } else if (entry.isFile()) {
        if ((await stat(full)).size <= MAX_FILE_BYTES) out.push(normalizePath(relative(root, full)));
      }
    }
  }
  await recurse(root);
  return out.sort();
}

/**
 * Encrypts every file, stores it, and returns the manifest.
 *
 * `existingSalt` MUST be passed when re-ingesting a project. Generating a fresh salt
 * changes every fileId, and since fileIds are what grants point at, every existing
 * grant would silently stop matching anything.
 */
export async function buildManifest(opts: {
  root: string;
  projectId: Hex;
  projectName: string;
  owner: Address;
  masterKey: Buffer;
  storage: Storage;
  existingSalt?: Hex;
  createdAt?: number;
}): Promise<Manifest> {
  const salt = opts.existingSalt ?? newProjectSalt();
  const now = Math.floor(Date.now() / 1000);
  const paths = await walk(opts.root);

  const files: ManifestEntry[] = [];
  for (const path of paths) {
    const plaintext = await readFile(join(opts.root, path));
    const fileId = computeFileId(salt, path);
    const blob = envelopeToBytes(encrypt(plaintext, fileKey(opts.masterKey, opts.projectId, fileId)));
    files.push({
      path,
      fileId,
      cid: await opts.storage.put(blob),
      size: plaintext.length,
      sha256: sha256Hex(blob),
    });
  }

  return {
    v: 1,
    projectId: opts.projectId,
    projectName: opts.projectName,
    owner: opts.owner,
    projectSalt: salt,
    createdAt: opts.createdAt ?? now,
    updatedAt: now,
    files,
  };
}

export async function putManifest(manifest: Manifest, masterKey: Buffer, storage: Storage): Promise<string> {
  const blob = envelopeToBytes(
    encrypt(Buffer.from(JSON.stringify(manifest), 'utf8'), manifestKey(masterKey, manifest.projectId)),
  );
  return storage.put(blob);
}

export async function getManifest(
  cid: string,
  projectId: Hex,
  masterKey: Buffer,
  storage: Storage,
): Promise<Manifest> {
  const blob = await storage.get(cid);
  return JSON.parse(
    decrypt(bytesToEnvelope(blob), manifestKey(masterKey, projectId)).toString('utf8'),
  ) as Manifest;
}

/**
 * Reads one file out of a project.
 *
 * The gatekeeper looks the path up in the decrypted manifest rather than recomputing
 * its fileId, so the salt matters only at build time and the hot path stays a map
 * lookup. Returns PLAINTEXT — the caller never sees a key.
 */
export async function readFileFromManifest(
  manifest: Manifest,
  path: string,
  masterKey: Buffer,
  storage: Storage,
): Promise<{ entry: ManifestEntry; plaintext: Buffer }> {
  const normalized = normalizePath(path);
  const entry = manifest.files.find((f) => f.path === normalized);
  if (!entry) throw new Error(`no such file in project: ${normalized}`);

  const blob = await storage.get(entry.cid);
  if (sha256Hex(blob) !== entry.sha256) {
    throw new Error(`blob for ${normalized} does not match the manifest hash — refusing to decrypt`);
  }
  const plaintext = decrypt(bytesToEnvelope(blob), fileKey(masterKey, manifest.projectId, entry.fileId));
  return { entry, plaintext };
}
