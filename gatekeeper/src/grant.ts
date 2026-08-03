/**
 * Demo controls: grant and revoke access for the demo agent.
 *
 *   npm run grant                      # grants src/auth/** for 10 minutes
 *   npm run grant -- src/billing 30    # grant a different prefix, 30 minutes
 *   npm run revoke
 *
 * Note the prefix is matched against the manifest and the FULL resulting selection is
 * sent. A grant replaces the previous one (contract decision D2), so sending only the
 * newly-added files would silently drop everything else.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import dotenv from 'dotenv';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: join(ROOT, '.env') });

import { createPublicClient, createWalletClient, http, getAddress, parseEventLogs, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';

import { POLICY_REGISTRY_ABI } from '../../chain/src/abi.js';
import { masterKeyFromHex } from './crypto.js';
import { makeStorage } from './storage.js';
import { getManifest } from './manifest.js';

const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://sepolia-rollup.arbitrum.io/rpc';
const key = (v: string) => (v.startsWith('0x') ? v : `0x${v}`) as Hex;

async function main() {
  const revoking = process.argv.includes('--revoke');
  const args = process.argv.slice(2).filter((a) => a !== '--revoke');
  const prefix = args[0] ?? 'src/auth';
  const minutes = Number(args[1] ?? 10);

  const owner = privateKeyToAccount(key(process.env.DEPLOYER_PRIVATE_KEY!));
  const registry = getAddress(process.env.POLICY_REGISTRY_ADDRESS!);
  const projectId = process.env.PROMPTSHIELD_PROJECT_ID as Hex;
  const agent = getAddress(process.env.DEMO_AGENT_ADDRESS!);
  if (!projectId) throw new Error('PROMPTSHIELD_PROJECT_ID unset — run `npm run seed` first');

  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
  const wallet = createWalletClient({ account: owner, chain: arbitrumSepolia, transport: http(RPC) });

  const send = async (functionName: string, fnArgs: unknown[]) => {
    const hash = await wallet.writeContract({
      address: registry,
      abi: POLICY_REGISTRY_ABI,
      functionName: functionName as never,
      args: fnArgs as never,
    });
    return publicClient.waitForTransactionReceipt({ hash });
  };

  if (revoking) {
    const grantId = (await publicClient.readContract({
      address: registry,
      abi: POLICY_REGISTRY_ABI,
      functionName: 'getActiveGrant',
      args: [projectId, agent],
    })) as Hex;

    if (grantId === `0x${'0'.repeat(64)}`) {
      console.log('no active grant to revoke');
      return;
    }
    await send('revokePermission', [grantId]);
    console.log(`revoked grant ${grantId}`);
    console.log('the agent is denied on its next read — nothing was pushed to it');
    return;
  }

  const cid = (await publicClient.readContract({
    address: registry,
    abi: POLICY_REGISTRY_ABI,
    functionName: 'getManifestCid',
    args: [projectId],
  })) as string;

  const manifest = await getManifest(cid, projectId, masterKeyFromHex(process.env.MASTER_KEY!), makeStorage());
  const selected = manifest.files.filter((f) => f.path.startsWith(prefix));
  if (!selected.length) {
    console.error(`no files match "${prefix}". Available:\n  ${manifest.files.map((f) => f.path).join('\n  ')}`);
    process.exit(1);
  }

  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + minutes * 60);
  const receipt = await send('grantPermission', [projectId, agent, selected.map((f) => f.fileId), expiresAt]);
  const grantId = parseEventLogs({ abi: POLICY_REGISTRY_ABI, logs: receipt.logs, eventName: 'PermissionGranted' })[0]
    ?.args.grant_id;

  console.log(`granted ${selected.length} file(s) to ${agent} for ${minutes} min`);
  for (const f of selected) console.log(`  ${f.path}`);
  console.log(`\ngrant ${grantId}`);
  console.log(`expires ${new Date(Number(expiresAt) * 1000).toLocaleTimeString()}`);

  const denied = manifest.files.filter((f) => !f.path.startsWith(prefix));
  if (denied.length) console.log(`\nstill denied: ${denied.map((f) => f.path).join(', ')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
