/**
 * Creates the demo project: a small realistic repo, encrypted, stored, and registered
 * on-chain. Also doubles as the Day 8 demo reset — re-running gives a clean project.
 *
 * Writes PROMPTSHIELD_PROJECT_ID back to .env so the MCP server and the grant/revoke
 * scripts all agree on which project they are talking about.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import dotenv from 'dotenv';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ENV_PATH = join(ROOT, '.env');
dotenv.config({ path: ENV_PATH });

import { createPublicClient, createWalletClient, http, keccak256, encodePacked, getAddress, type Hex } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';

import { POLICY_REGISTRY_ABI } from '../../chain/src/abi.js';
import { masterKeyFromHex } from './crypto.js';
import { makeStorage } from './storage.js';
import { buildManifest, putManifest } from './manifest.js';

const DEMO_DIR = join(ROOT, 'demo-project');
const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://arbitrum-sepolia.drpc.org';

/** Deliberately includes a file the demo will DENY — that beat is the whole point. */
const FILES: Record<string, string> = {
  'src/auth/login.ts': `import { verifyPassword } from './crypto';
import { findUser } from '../db/users';

export async function login(email: string, password: string) {
  const user = await findUser(email);
  if (!user) return { ok: false, reason: 'no such user' };

  const valid = await verifyPassword(password, user.passwordHash);
  return valid ? { ok: true, userId: user.id } : { ok: false, reason: 'bad password' };
}
`,
  'src/auth/crypto.ts': `import { scrypt, timingSafeEqual } from 'node:crypto';

export async function verifyPassword(plain: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const derived = await new Promise<Buffer>((res, rej) =>
    scrypt(plain, salt, 64, (e, k) => (e ? rej(e) : res(k))),
  );
  return timingSafeEqual(Buffer.from(hash, 'hex'), derived);
}
`,
  'src/billing/stripe.ts': `import Stripe from 'stripe';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function chargeCustomer(customerId: string, amountCents: number) {
  return stripe.paymentIntents.create({
    customer: customerId,
    amount: amountCents,
    currency: 'usd',
    confirm: true,
  });
}
`,
  // Fake values, but deliberately NOT in any real vendor's key format. A convincing
  // vendor-shaped key string trips GitHub's secret scanner and blocks the push — and
  // clicking through that warning is exactly the habit you do not want.
  '.env': `STRIPE_SECRET_KEY=sk_demo_0000_fake_value_for_demo_only
DATABASE_URL=postgres://admin:hunter2@prod-db.internal:5432/app
JWT_SIGNING_SECRET=b7f3a91c4e2d8f60a5c1e9b3d7f2a8c4
`,
  'README.md': `# demo-app

A small service used to demonstrate PromptShield.
`,
};

/** Persists a value into .env, replacing any existing line for that key. */
async function setEnv(key: string, value: string) {
  // On a deployed host there is no .env — the platform injects the environment
  // directly — so a missing file is an empty one, not a failure. Without this,
  // seeding on a host dies here before it registers anything.
  const current = await readFile(ENV_PATH, 'utf8').catch(() => '');
  const line = `${key}=${value}`;
  const next = new RegExp(`^${key}=.*$`, 'm').test(current)
    ? current.replace(new RegExp(`^${key}=.*$`, 'm'), line)
    : `${current.trimEnd()}\n${line}\n`;
  await writeFile(ENV_PATH, next);
}

async function main() {
  const key = (v: string) => (v.startsWith('0x') ? v : `0x${v}`) as Hex;
  const owner = privateKeyToAccount(key(process.env.DEPLOYER_PRIVATE_KEY!));
  const relayer = privateKeyToAccount(key(process.env.RELAYER_PRIVATE_KEY!));
  const registry = getAddress(process.env.POLICY_REGISTRY_ADDRESS!);

  // The agent wallet only ever signs a login nonce, so it needs no funding.
  let agentKey = process.env.DEMO_AGENT_PRIVATE_KEY;
  if (!agentKey) {
    agentKey = generatePrivateKey();
    await setEnv('DEMO_AGENT_PRIVATE_KEY', agentKey);
    console.log('generated a demo agent wallet');
  }
  const agent = privateKeyToAccount(key(agentKey));
  await setEnv('DEMO_AGENT_ADDRESS', agent.address);

  // ---- write the demo repo ------------------------------------------------
  await rm(DEMO_DIR, { recursive: true, force: true });
  for (const [path, content] of Object.entries(FILES)) {
    const full = join(DEMO_DIR, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  console.log(`wrote ${Object.keys(FILES).length} files to demo-project/`);

  const ownerAddress = process.env.DEMO_OWNER_ADDRESS && process.env.DEMO_OWNER_ADDRESS.trim()
    ? getAddress(process.env.DEMO_OWNER_ADDRESS.trim())
    : owner.address;

  const projectId = keccak256(encodePacked(['address', 'string'], [ownerAddress, `demo-app-${Date.now()}`]));

  const storage = makeStorage();

  const manifest = await buildManifest({
    root: DEMO_DIR,
    projectId,
    projectName: 'demo-app',
    owner: ownerAddress,
    masterKey: masterKeyFromHex(process.env.MASTER_KEY!),
    storage,
  });
  const cid = await putManifest(manifest, masterKeyFromHex(process.env.MASTER_KEY!), storage);
  console.log(`encrypted ${manifest.files.length} files → ${storage.kind} storage`);

  // Destroy the plaintext. Without this the demo is theatre: Claude Code could open
  // demo-project/.env with its ordinary file tools and never touch PromptShield at
  // all. The encrypted blobs are now the only copy, which is what makes the MCP
  // server the only door rather than merely the intended one.
  await rm(DEMO_DIR, { recursive: true, force: true });
  console.log('plaintext deleted — encrypted blobs are now the only copy');

  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
  const wallet = createWalletClient({ account: owner, chain: arbitrumSepolia, transport: http(RPC) });
  const hash = await wallet.writeContract({
    address: registry,
    abi: POLICY_REGISTRY_ABI,
    functionName: 'registerProject',
    args: [projectId, cid, relayer.address],
  });
  await publicClient.waitForTransactionReceipt({ hash });

  await setEnv('PROMPTSHIELD_PROJECT_ID', projectId);

  console.log(`\nregistered on-chain`);
  console.log(`  project   ${projectId}`);
  console.log(`  agent     ${agent.address}`);
  console.log(`  files     ${manifest.files.map((f) => f.path).join(', ')}`);
  console.log(`\nno grants yet — every read will be denied until you run: npm run grant`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
