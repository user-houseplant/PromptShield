/**
 * Day 1 smoke test — proves the whole pipeline before any real code exists.
 *
 *   1. Can we reach Arbitrum Sepolia?
 *   2. Are the deployer and relayer funded, and are they actually different?
 *   3. Can TypeScript call a Rust/Stylus contract and get an answer back?
 *
 * Step 3 is the one that matters. Stylus contracts are ABI-compatible with
 * Solidity, so if viem can read a Rust contract's state, the seam between the
 * contract and everything else is proven — on Day 1, not Day 4.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import dotenv from 'dotenv';

// The single .env lives at the repo root, but scripts run from their own package
// directory. `dotenv/config` would look in the cwd and silently find nothing —
// every secret reads as undefined with no error. Always resolve from this file.
dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  getAddress,
  type Address,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';

const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://sepolia-rollup.arbitrum.io/rpc';

/** The `cargo stylus new` template contract. */
const COUNTER_ABI = [
  { type: 'function', name: 'number', inputs: [], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'increment', inputs: [], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'setNumber', inputs: [{ type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
] as const;

const ok = (m: string) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m: string) => console.log(`  \x1b[31m✗\x1b[0m ${m}`);
const warn = (m: string) => console.log(`  \x1b[33m!\x1b[0m ${m}`);

function normalizeKey(raw?: string): `0x${string}` | undefined {
  if (!raw) return undefined;
  const t = raw.trim();
  if (!t) return undefined;
  return (t.startsWith('0x') ? t : `0x${t}`) as `0x${string}`;
}

async function main() {
  let failed = false;
  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });

  // ---- 1. chain reachable -------------------------------------------------
  console.log('\n\x1b[1m1. Chain connection\x1b[0m');
  const chainId = await publicClient.getChainId();
  const block = await publicClient.getBlockNumber();
  if (chainId !== arbitrumSepolia.id) {
    bad(`wrong chain: got ${chainId}, expected ${arbitrumSepolia.id} (Arbitrum Sepolia)`);
    failed = true;
  } else {
    ok(`Arbitrum Sepolia (${chainId}) @ block ${block}`);
  }
  ok(`RPC ${RPC.includes('alchemy') ? 'Alchemy (dedicated)' : 'public endpoint — rate-limited, fine for now'}`);

  // ---- 2. wallets ---------------------------------------------------------
  console.log('\n\x1b[1m2. Wallets\x1b[0m');
  const deployerKey = normalizeKey(process.env.DEPLOYER_PRIVATE_KEY);
  const relayerKey = normalizeKey(process.env.RELAYER_PRIVATE_KEY);
  const seen: Record<string, Address> = {};

  for (const [label, key] of [['deployer', deployerKey], ['relayer', relayerKey]] as const) {
    if (!key) {
      warn(`${label}: no key in .env yet`);
      continue;
    }
    let addr: Address;
    try {
      addr = privateKeyToAccount(key).address;
    } catch {
      bad(`${label}: key is malformed (need 32-byte hex)`);
      failed = true;
      continue;
    }
    seen[label] = addr;
    const bal = await publicClient.getBalance({ address: addr });
    const eth = formatEther(bal);
    if (bal === 0n) {
      bad(`${label} ${addr} — 0 ETH, needs funding`);
      failed = true;
    } else {
      ok(`${label} ${addr} — ${eth} ETH`);
    }
  }

  if (seen.deployer && seen.relayer) {
    if (seen.deployer === seen.relayer) {
      // Doc A / Doc C both depend on these being distinct.
      bad('deployer and relayer are the SAME wallet — concurrent audit writes will');
      bad('  race on the nonce and silently drop access-log transactions');
      failed = true;
    } else {
      ok('deployer and relayer are distinct wallets');
    }
  }

  // ---- 3. can TypeScript read a Rust contract? ----------------------------
  console.log('\n\x1b[1m3. Stylus contract call\x1b[0m');
  const counter = process.env.COUNTER_ADDRESS?.trim();
  if (!counter) {
    warn('COUNTER_ADDRESS not set — deploy the Stylus counter, then add it to .env');
  } else {
    const address = getAddress(counter);
    const code = await publicClient.getCode({ address });
    if (!code || code === '0x') {
      bad(`no contract deployed at ${address}`);
      failed = true;
    } else {
      const value = await publicClient.readContract({ address, abi: COUNTER_ABI, functionName: 'number' });
      ok(`read number() from Rust contract → ${value}`);
      ok('TypeScript ↔ Stylus seam works');

      if (deployerKey) {
        const wallet = createWalletClient({
          account: privateKeyToAccount(deployerKey),
          chain: arbitrumSepolia,
          transport: http(RPC),
        });
        const hash = await wallet.writeContract({ address, abi: COUNTER_ABI, functionName: 'increment' });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        const after = await publicClient.readContract({ address, abi: COUNTER_ABI, functionName: 'number' });
        if (after === value + 1n) {
          ok(`increment() → ${after}  (gas ${receipt.gasUsed}, tx ${hash.slice(0, 12)}…)`);
          ok('writes work too — full round trip proven');
        } else {
          bad(`increment() did not advance state: ${value} → ${after}`);
          failed = true;
        }
      }
    }
  }

  console.log(
    failed
      ? '\n\x1b[31mSMOKE TEST FAILED\x1b[0m — fix the ✗ items above\n'
      : '\n\x1b[32mSMOKE TEST PASSED\x1b[0m\n',
  );
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('\n\x1b[31mCRASHED\x1b[0m', e instanceof Error ? e.message : e);
  process.exit(1);
});
