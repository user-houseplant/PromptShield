/**
 * End-to-end test of the permission flow against the deployed contract.
 *
 * This is the Day 2/3 vertical slice on the chain side: one project, one grant, one
 * allow, one deny — run for real on Arbitrum Sepolia. It walks the same five beats
 * as the demo, so if this passes, the demo's chain behaviour is proven.
 *
 * Every write is a real transaction, so a full run costs a few cents of testnet ETH
 * and takes ~30s.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  encodePacked,
  toHex,
  concatHex,
  parseEventLogs,
  getAddress,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';
import { POLICY_REGISTRY_ABI } from './abi.js';

const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://sepolia-rollup.arbitrum.io/rpc';
const REGISTRY = getAddress(process.env.POLICY_REGISTRY_ADDRESS!);

const key = (v?: string): Hex => (v!.startsWith('0x') ? v! : `0x${v}`) as Hex;
const owner = privateKeyToAccount(key(process.env.DEPLOYER_PRIVATE_KEY));
const gatekeeper = privateKeyToAccount(key(process.env.RELAYER_PRIVATE_KEY));

const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
const ownerWallet = createWalletClient({ account: owner, chain: arbitrumSepolia, transport: http(RPC) });
const gkWallet = createWalletClient({ account: gatekeeper, chain: arbitrumSepolia, transport: http(RPC) });

let failures = 0;
const pass = (m: string) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const fail = (m: string) => {
  console.log(`  \x1b[31m✗\x1b[0m ${m}`);
  failures++;
};
const expect = (actual: boolean, wanted: boolean, label: string) =>
  actual === wanted ? pass(label) : fail(`${label} — expected ${wanted}, got ${actual}`);

/** Doc B: fileId = keccak256(projectSalt ++ relativePath). Salt, not projectId. */
const fileId = (salt: Hex, path: string): Hex => keccak256(concatHex([salt, toHex(path)]));

async function send(wallet: typeof ownerWallet, functionName: any, args: any[]) {
  const hash = await wallet.writeContract({
    address: REGISTRY,
    abi: POLICY_REGISTRY_ABI,
    functionName,
    args: args as any,
  });
  return publicClient.waitForTransactionReceipt({ hash });
}

const read = (functionName: any, args: any[]) =>
  publicClient.readContract({ address: REGISTRY, abi: POLICY_REGISTRY_ABI, functionName, args: args as any });

async function main() {
  console.log(`\nRegistry ${REGISTRY}`);
  console.log(`Owner    ${owner.address}`);
  console.log(`Gatekeeper/relayer ${gatekeeper.address}`);

  // Unique per run so repeated runs never collide on ProjectExists.
  const projectId = keccak256(encodePacked(['address', 'string'], [owner.address, `demo-${Date.now()}`]));
  const salt = keccak256(toHex(`salt-${Date.now()}`));
  const agent: Address = '0x00000000000000000000000000000000000A9E17';

  const authFile = fileId(salt, 'src/auth/login.ts');
  const envFile = fileId(salt, '.env');

  // ---- 1. register --------------------------------------------------------
  console.log('\n\x1b[1m1. Register project\x1b[0m');
  await send(ownerWallet, 'registerProject', [projectId, 'bafyDemoManifestCID', gatekeeper.address]);
  const storedOwner = (await read('getProjectOwner', [projectId])) as Address;
  storedOwner.toLowerCase() === owner.address.toLowerCase()
    ? pass('project registered, owner recorded')
    : fail(`owner mismatch: ${storedOwner}`);

  // ---- 2. denied before any grant ----------------------------------------
  console.log('\n\x1b[1m2. Agent has no grant yet\x1b[0m');
  const noGrant = (await read('getActiveGrant', [projectId, agent])) as Hex;
  expect(noGrant === `0x${'0'.repeat(64)}`, true, 'getActiveGrant returns zero');

  // The audit log must be able to record this — it is the demo's first beat, and a
  // grant_id-shaped requestAccess could not have expressed it.
  const denyReceipt = await send(gkWallet, 'requestAccess', [projectId, agent, authFile]);
  const denyLogs = parseEventLogs({ abi: POLICY_REGISTRY_ABI, logs: denyReceipt.logs, eventName: 'AccessRequested' });
  denyLogs.length === 1 && denyLogs[0].args.allowed === false
    ? pass('denial logged on-chain with allowed=false')
    : fail('no-grant denial was not logged correctly');

  // ---- 3. grant -----------------------------------------------------------
  console.log('\n\x1b[1m3. Grant src/auth only, 10 minutes\x1b[0m');
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 600);
  const grantReceipt = await send(ownerWallet, 'grantPermission', [projectId, agent, [authFile], expiresAt]);
  const granted = parseEventLogs({ abi: POLICY_REGISTRY_ABI, logs: grantReceipt.logs, eventName: 'PermissionGranted' });
  const grantId = granted[0]?.args.grant_id as Hex;
  grantId ? pass(`grant ${grantId.slice(0, 12)}… issued`) : fail('no PermissionGranted event');

  const active = (await read('getActiveGrant', [projectId, agent])) as Hex;
  expect(active === grantId, true, 'getActiveGrant matches issued grant');

  // ---- 4. the two verdicts ------------------------------------------------
  console.log('\n\x1b[1m4. Permission checks\x1b[0m');
  expect((await read('verifyPermission', [grantId, authFile])) as boolean, true, 'granted file → allowed');
  // The money shot: a live, unexpired grant still cannot reach an out-of-scope file.
  expect((await read('verifyPermission', [grantId, envFile])) as boolean, false, '.env → DENIED despite valid grant');

  // ---- 5. contract recomputes the verdict, does not trust the caller -------
  console.log('\n\x1b[1m5. Audit log integrity\x1b[0m');
  const allowReceipt = await send(gkWallet, 'requestAccess', [projectId, agent, authFile]);
  const allowLogs = parseEventLogs({ abi: POLICY_REGISTRY_ABI, logs: allowReceipt.logs, eventName: 'AccessRequested' });
  expect(allowLogs[0]?.args.allowed === true, true, 'allowed read logged as allowed=true');

  try {
    // Owner is not the registered gatekeeper, so this must be rejected.
    await send(ownerWallet, 'requestAccess', [projectId, agent, authFile]);
    fail('non-gatekeeper was able to write an audit entry');
  } catch {
    pass('non-gatekeeper rejected — audit log cannot be spammed');
  }

  // ---- 6. revoke ----------------------------------------------------------
  console.log('\n\x1b[1m6. Revoke\x1b[0m');
  await send(ownerWallet, 'revokePermission', [grantId]);
  expect(
    (await read('verifyPermission', [grantId, authFile])) as boolean,
    false,
    'previously-readable file → denied after revoke',
  );

  await send(ownerWallet, 'revokePermission', [grantId]);
  pass('double revoke is a no-op, not a revert');

  console.log(
    failures === 0
      ? `\n\x1b[32mE2E PASSED\x1b[0m — https://sepolia.arbiscan.io/address/${REGISTRY}\n`
      : `\n\x1b[31mE2E FAILED\x1b[0m — ${failures} check(s)\n`,
  );
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('\n\x1b[31mCRASHED\x1b[0m', e instanceof Error ? e.message : e);
  process.exit(1);
});
