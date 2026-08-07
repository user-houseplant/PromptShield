/**
 * The gatekeeper's core read logic — Part 2 of `docs/03-REQUEST-FLOW.md`.
 *
 * Kept separate from the HTTP layer so the same code is exercised by `slice.ts`,
 * by the server, and by tests.
 *
 * The invariant this file exists to protect: nothing is decrypted until the chain
 * has said yes, and what leaves is plaintext for exactly one file — never a key.
 */
import type { Address, Hex, PublicClient } from 'viem';
import { POLICY_REGISTRY_ABI } from '../../chain/src/abi.js';
import type { AuditLogger } from '../../chain/src/audit.js';
import { normalizePath } from './crypto.js';
import { getManifest, readFileFromManifest, type Manifest, type ManifestEntry } from './manifest.js';
import type { Storage } from './storage.js';

const ZERO_BYTES32 = `0x${'0'.repeat(64)}` as Hex;

export type AccessResult =
  | { ok: true; path: string; plaintext: string }
  | { ok: false; status: 403 | 404; reason: string };

/**
 * The chain's answer about one path, with no side effects.
 *
 * Split out from `readFile` because the access-request wait loop re-asks this every
 * couple of seconds while a human decides. `readFile` writes to the audit log, and a
 * ledger entry per poll would drown the real decisions in noise.
 */
export type AccessCheck =
  | { found: false; reason: string }
  | {
      found: true;
      entry: ManifestEntry;
      projectName: string;
      grantId: Hex;
      allowed: boolean;
      /** Denial text for the agent. Null when allowed. */
      denial: string | null;
    };

export class Gatekeeper {
  /** projectId -> decrypted manifest. Fetched once; the hot path is a map lookup. */
  private manifests = new Map<Hex, { manifest: Manifest; cid: string }>();
  /** Owners never change — the contract exposes no transfer — so this is cached for good. */
  private owners = new Map<Hex, Address>();

  constructor(
    private readonly deps: {
      publicClient: PublicClient;
      registry: Address;
      storage: Storage;
      masterKey: Buffer;
      audit: AuditLogger;
    },
  ) {}

  private read(functionName: string, args: unknown[]) {
    return this.deps.publicClient.readContract({
      address: this.deps.registry,
      abi: POLICY_REGISTRY_ABI,
      functionName: functionName as never,
      args: args as never,
    });
  }

  /**
   * The manifest CID is read from the chain rather than held locally, so the
   * gatekeeper needs no database — the contract is the source of truth. Cached by
   * CID, so `update_manifest` invalidates naturally.
   */
  async manifestFor(projectId: Hex): Promise<Manifest> {
    const cid = (await this.read('getManifestCid', [projectId])) as string;
    if (!cid) throw new Error(`project ${projectId} is not registered on-chain`);

    const cached = this.manifests.get(projectId);
    if (cached && cached.cid === cid) return cached.manifest;

    const manifest = await getManifest(cid, projectId, this.deps.masterKey, this.deps.storage);
    this.manifests.set(projectId, { manifest, cid });
    return manifest;
  }

  async ownerOf(projectId: Hex): Promise<Address> {
    const cached = this.owners.get(projectId);
    if (cached) return cached;
    const owner = (await this.read('getProjectOwner', [projectId])) as Address;
    this.owners.set(projectId, owner);
    return owner;
  }

  async assertOwner(projectId: Hex, caller: Address, action: string) {
    const owner = await this.ownerOf(projectId);
    if (owner.toLowerCase() !== caller.toLowerCase()) {
      throw new Error(`only the project owner can ${action}`);
    }
  }

  /**
   * The owner's view: every file in the project, with the fileIds needed to build a
   * grant. Callers must prove ownership first — this deliberately bypasses the
   * per-agent filtering that `listAccessible` applies.
   */
  async listAllFiles(projectId: Hex, caller: Address) {
    await this.assertOwner(projectId, caller, 'list all files');
    const owner = await this.ownerOf(projectId);
    const manifest = await this.manifestFor(projectId);
    return {
      projectName: manifest.projectName,
      owner,
      files: manifest.files.map((f) => ({ path: f.path, fileId: f.fileId, size: f.size })),
    };
  }

  /** Files this agent may currently read. The agent must not see the rest of the tree. */
  async listAccessible(projectId: Hex, agent: Address): Promise<string[]> {
    const manifest = await this.manifestFor(projectId);
    const grantId = (await this.read('getActiveGrant', [projectId, agent])) as Hex;
    if (grantId === ZERO_BYTES32) return [];

    const verdicts = await Promise.all(
      manifest.files.map((f) => this.read('verifyPermission', [grantId, f.fileId]) as Promise<boolean>),
    );
    return manifest.files.filter((_, i) => verdicts[i]).map((f) => f.path);
  }

  /**
   * Steps 4–6 of the read: resolve the path, then ask the chain. Writes nothing.
   *
   * Callers decide what to do with the verdict — `readFile` logs it and decrypts, the
   * request queue re-runs it on a timer while a human decides.
   */
  async checkAccess(projectId: Hex, agent: Address, path: string): Promise<AccessCheck> {
    let normalized: string;
    try {
      normalized = normalizePath(path);
    } catch {
      return { found: false, reason: `Invalid path: ${path}` };
    }

    const manifest = await this.manifestFor(projectId);
    const entry = manifest.files.find((f) => f.path === normalized);

    // A path that isn't in the project is not an access decision, so it is not
    // logged on-chain — that would pollute the audit trail with noise. It also must
    // never raise a request card: an agent could otherwise probe for filenames and
    // read the answer off the owner's screen.
    if (!entry) {
      return { found: false, reason: `No such file in project ${manifest.projectName}: ${normalized}` };
    }

    const grantId = (await this.read('getActiveGrant', [projectId, agent])) as Hex;
    const allowed =
      grantId !== ZERO_BYTES32 && ((await this.read('verifyPermission', [grantId, entry.fileId])) as boolean);

    return {
      found: true,
      entry,
      projectName: manifest.projectName,
      grantId,
      allowed,
      denial: allowed
        ? null
        : grantId === ZERO_BYTES32
          ? `Access denied: no active grant for this agent on project ${manifest.projectName}.`
          : `Access denied: ${normalized} is not in your granted scope (grant ${grantId.slice(0, 10)}…).`,
    };
  }

  /** Step 7b. Only ever called once the chain has already said yes. */
  async reveal(projectId: Hex, path: string): Promise<string> {
    const manifest = await this.manifestFor(projectId);
    const { plaintext } = await readFileFromManifest(manifest, path, this.deps.masterKey, this.deps.storage);
    return plaintext.toString('utf8');
  }

  /** Records an access decision on-chain. Fire-and-forget — never on the agent's critical path. */
  record(projectId: Hex, agent: Address, fileId: Hex) {
    this.deps.audit.log({ projectId, agent, fileId });
  }

  /** The 8-step read. Returns plaintext or a denial; never a decryption key. */
  async readFile(projectId: Hex, agent: Address, path: string): Promise<AccessResult> {
    const check = await this.checkAccess(projectId, agent, path);
    if (!check.found) return { ok: false, status: 404, reason: check.reason };

    // Both outcomes are logged, and neither blocks the response.
    this.record(projectId, agent, check.entry.fileId);

    if (!check.allowed) return { ok: false, status: 403, reason: check.denial! };
    return { ok: true, path: check.entry.path, plaintext: await this.reveal(projectId, check.entry.path) };
  }
}
