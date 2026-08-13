/**
 * THE VERTICAL SLICE — encryption + storage + chain, end to end.
 *
 * Creates a throwaway project, encrypts it, registers it on Arbitrum Sepolia, grants
 * one folder to an agent, then runs the real 8-step read flow from
 * `docs/03-REQUEST-FLOW.md` four times:
 *
 *   1. before any grant           → denied
 *   2. a granted file             → plaintext returned
 *   3. .env, with a valid grant   → denied      ← the money shot
 *   4. after revoke               → denied
 *
 * No mocks, no shortcuts: every verdict comes from the deployed contract, and every
 * byte is really AES-256-GCM encrypted on disk.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import dotenv from 'dotenv';

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  encodePacked,
  parseEventLogs,
  getAddress,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';

import { POLICY_REGISTRY_ABI } from '../../chain/src/abi.js';
import { AuditLogger } from '../../chain/src/audit.js';
import { masterKeyFromHex, normalizePath } from './crypto.js';
import { LocalStorage } from './storage.js';
import { buildManifest, putManifest, readFileFromManifest, type Manifest } from './manifest.js';

const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://sepolia-rollup.arbitrum.io/rpc';
const REGISTRY = getAddress(process.env.POLICY_REGISTRY_ADDRESS!);
const MASTER = masterKeyFromHex(process.env.MASTER_KEY!);

const hexKey = (v?: string): Hex => (v!.startsWith('0x') ? v! : `0x${v}`) as Hex;
const owner = privateKeyToAccount(hexKey(process.env.DEPLOYER_PRIVATE_KEY));
const gatekeeper = privateKeyToAccount(hexKey(process.env.RELAYER_PRIVATE_KEY));
const agent = privateKeyToAccount(keccak256(Buffer.from('promptshield-demo-agent')));

const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
const ownerWallet = createWalletClient({ account: owner, chain: arbitrumSepolia, transport: http(RPC) });
const gkWallet = createWalletClient({ account: gatekeeper, chain: arbitrumSepolia, transport: http(RPC) });

let failures = 0;
const pass = (m: string) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const fail = (m: string) => {
  console.log(`  \x1b[31m✗\x1b[0m ${m}`);
  failures++;
};

const read = (functionName: any, args: any[]) =>
  publicClient.readContract({ address: REGISTRY, abi: POLICY_REGISTRY_ABI, functionName, args: args as any });

async function send(wallet: typeof ownerWallet, functionName: any, args: any[]) {
  const hash = await wallet.writeContract({
    address: REGISTRY,
    abi: POLICY_REGISTRY_ABI,
    functionName,
    args: args as any,
  });
  return publicClient.waitForTransactionReceipt({ hash });
}

type ReadResult = { ok: true; plaintext: string } | { ok: false; reason: string };

/**
 * The gatekeeper's read path, per Doc C. Returns PLAINTEXT or a denial — never a key.
 *
 * Step order matters: permission is checked BEFORE any decryption happens, and the
 * audit write is fired without being awaited so the agent never waits on block time.
 */
async function gatekeeperRead(
  manifest: Manifest,
  path: string,
  storage: LocalStorage,
  audit: AuditLogger,
): Promise<ReadResult> {
  const normalized = normalizePath(path);

  // Step 4 — resolve the path against the cached manifest.
  const entry = manifest.files.find((f) => f.path === normalized);
  if (!entry) return { ok: false, reason: `no such file in project: ${normalized}` };

  // Steps 5 & 6 — two free view calls.
  const grantId = (await read('getActiveGrant', [manifest.projectId, agent.address])) as Hex;
  const allowed =
    grantId !== `0x${'0'.repeat(64)}` && ((await read('verifyPermission', [grantId, entry.fileId])) as boolean);

  // Step 8 — audit both outcomes, fire-and-forget. Serialized inside AuditLogger so
  // concurrent reads cannot race on the relayer's nonce and drop events.
  audit.log({ projectId: manifest.projectId, agent: agent.address, fileId: entry.fileId });

  if (!allowed) {
    return {
      ok: false,
      reason:
        grantId === `0x${'0'.repeat(64)}`
          ? `Access denied: no active grant for this agent on project ${manifest.projectName}.`
          : `Access denied: ${normalized} is not in your granted scope (grant ${grantId.slice(0, 10)}…).`,
    };
  }

  // Step 7b — only now is anything decrypted.
  const { plaintext } = await readFileFromManifest(manifest, normalized, MASTER, storage);
  return { ok: true, plaintext: plaintext.toString('utf8') };
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'promptshield-demo-'));
  const storeDir = await mkdtemp(join(tmpdir(), 'promptshield-store-'));
  const storage = new LocalStorage(storeDir);

  try {
    // ---- seed a realistic little repo ------------------------------------
    await mkdir(join(root, 'src/auth'), { recursive: true });
    await writeFile(join(root, 'src/auth/login.ts'), 'export function login(u: string) {\n  return verify(u);\n}\n');
    await writeFile(join(root, '.env'), 'STRIPE_SECRET_KEY=sk_demo_never_show_this\n');

    console.log('\n\x1b[1m1. Encrypt and store the project\x1b[0m');
    const projectId = keccak256(encodePacked(['address', 'string'], [owner.address, `slice-${Date.now()}`]));
    const manifest = await buildManifest({
      root,
      projectId,
      projectName: 'demo-app',
      owner: owner.address as Address,
      masterKey: MASTER,
      storage,
    });
    const manifestCid = await putManifest(manifest, MASTER, storage);
    pass(`${manifest.files.length} files encrypted → ${storage.kind} storage`);

    // Prove the blobs on disk really are unreadable.
    const rawBlob = await storage.get(manifest.files.find((f) => f.path === '.env')!.cid);
    rawBlob.toString('utf8').includes('sk_demo')
      ? fail('SECRET IS READABLE IN THE STORED BLOB')
      : pass('stored blob contains no plaintext secret');

    console.log('\n\x1b[1m2. Register on-chain\x1b[0m');
    await send(ownerWallet, 'registerProject', [projectId, manifestCid, gatekeeper.address]);
    pass(`registered, manifest cid ${manifestCid.slice(0, 16)}…`);

    const audit = new AuditLogger({
      publicClient: publicClient as any,
      walletClient: gkWallet,
      registry: REGISTRY,
      onError: (_e, err, attempt) => console.error(`  audit retry ${attempt}: ${err.message.split('\n')[0]}`),
      onSent: (_e, hash, status) => console.log(`  \x1b[90maudit tx ${hash} ${status}\x1b[0m`),
    });

    // Anchor the audit query before any access happens — Arbitrum blocks are ~0.25s,
    // so a window relative to a later transaction can miss the earliest events.
    const startBlock = await publicClient.getBlockNumber();

    // ---- beat 1: no grant -------------------------------------------------
    console.log('\n\x1b[1m3. Agent asks for src/auth/login.ts — no grant yet\x1b[0m');
    const before = await gatekeeperRead(manifest, 'src/auth/login.ts', storage, audit);
    before.ok ? fail('read succeeded without a grant') : pass(before.reason);

    // ---- grant ------------------------------------------------------------
    console.log('\n\x1b[1m4. Owner grants src/auth only, 10 minutes\x1b[0m');
    const authFileId = manifest.files.find((f) => f.path === 'src/auth/login.ts')!.fileId;
    const receipt = await send(ownerWallet, 'grantPermission', [
      projectId,
      agent.address,
      [authFileId],
      BigInt(Math.floor(Date.now() / 1000) + 600),
    ]);
    const grantId = parseEventLogs({ abi: POLICY_REGISTRY_ABI, logs: receipt.logs, eventName: 'PermissionGranted' })[0]
      ?.args.grant_id as Hex;
    pass(`grant ${grantId.slice(0, 12)}… issued to ${agent.address.slice(0, 10)}…`);

    // ---- beat 2: allowed --------------------------------------------------
    console.log('\n\x1b[1m5. Agent asks again for src/auth/login.ts\x1b[0m');
    const granted = await gatekeeperRead(manifest, 'src/auth/login.ts', storage, audit);
    granted.ok
      ? pass(`decrypted: ${JSON.stringify(granted.plaintext.split('\n')[0])}`)
      : fail(`granted file was denied: ${granted.reason}`);

    // ---- beat 3: the money shot -------------------------------------------
    console.log('\n\x1b[1m6. Agent asks for .env — grant is still valid\x1b[0m');
    const envRead = await gatekeeperRead(manifest, '.env', storage, audit);
    envRead.ok ? fail('.env WAS READABLE — file-level scoping is broken') : pass(envRead.reason);

    // ---- beat 4: revoke ---------------------------------------------------
    console.log('\n\x1b[1m7. Owner revokes, agent retries the file it just read\x1b[0m');
    await send(ownerWallet, 'revokePermission', [grantId]);
    const afterRevoke = await gatekeeperRead(manifest, 'src/auth/login.ts', storage, audit);
    afterRevoke.ok ? fail('file still readable after revoke') : pass(afterRevoke.reason);

    console.log('\n\x1b[1m8. Audit trail\x1b[0m');
    await audit.flush();
    const logs = await publicClient.getContractEvents({
      address: REGISTRY,
      abi: POLICY_REGISTRY_ABI,
      eventName: 'AccessRequested',
      args: { project_id: projectId },
      fromBlock: startBlock,
    });
    for (const l of logs) {
      const a = l.args as { allowed: boolean; file_id: Hex };
      const path = manifest.files.find((f) => f.fileId === a.file_id)?.path ?? '?';
      console.log(`  ${a.allowed ? '\x1b[32mALLOW\x1b[0m' : '\x1b[31mDENY \x1b[0m'} ${path}`);
    }
    logs.length === 4
      ? pass(`all 4 access events recorded on-chain — none dropped`)
      : fail(`expected 4 access events, got ${logs.length}`);

    console.log(
      failures === 0
        ? `\n\x1b[32mVERTICAL SLICE PASSED\x1b[0m — https://sepolia.arbiscan.io/address/${REGISTRY}\n`
        : `\n\x1b[31mVERTICAL SLICE FAILED\x1b[0m — ${failures} check(s)\n`,
    );
  } finally {
    await Promise.all([rm(root, { recursive: true, force: true }), rm(storeDir, { recursive: true, force: true })]);
  }
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('\n\x1b[31mCRASHED\x1b[0m', e instanceof Error ? e.message : e);
  process.exit(1);
});
