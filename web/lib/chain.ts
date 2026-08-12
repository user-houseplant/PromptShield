import { http, fallback, createConfig } from 'wagmi';
import { arbitrumSepolia } from 'wagmi/chains';
import { injected } from '@wagmi/core';
import type { Address, Hex } from 'viem';

/**
 * Injected connector only — no WalletConnect, so no project id is required and the
 * dashboard runs with nothing but a browser wallet. Adding RainbowKit later is a
 * drop-in once a WalletConnect project id exists.
 *
 * `injected` is imported from @wagmi/core rather than wagmi/connectors on purpose:
 * that barrel has no subpath exports, so it drags in Coinbase's SDK and a chain of
 * optional @x402/* packages npm never installs, and the build fails on modules this
 * app cannot reach.
 */
export const wagmiConfig = createConfig({
  chains: [arbitrumSepolia],
  connectors: [injected()],
  transports: {
    [arbitrumSepolia.id]: fallback([
      http('https://sepolia-rollup.arbitrum.io/rpc'),
      http('https://arbitrum-sepolia.blockpi.network/v1/rpc/public'),
      http('https://arbitrum-sepolia-rpc.publicnode.com'),
    ]),
  },
  ssr: true,
});

export const REGISTRY = process.env.NEXT_PUBLIC_POLICY_REGISTRY_ADDRESS as Address;
export const GATEKEEPER = (process.env.NEXT_PUBLIC_GATEKEEPER_URL || 'http://localhost:8787').replace(/\/$/, '');

/**
 * Which project the dashboard is looking at, asked at runtime.
 *
 * `npm run seed` mints a new project and rewrites .env. A build-time constant would
 * leave the UI on the previous project until the dev server restarts — the dashboard
 * and the agent then silently disagree, grants land on a project nobody is reading,
 * and everything looks broken for no visible reason.
 */
export async function fetchConfig(): Promise<{ projectId: Hex; demoAgent?: Address; registry?: Address }> {
  const res = await fetch(`${GATEKEEPER}/config`);
  if (!res.ok) throw new Error(`gatekeeper /config returned ${res.status}`);
  const cfg = (await res.json()) as { registry?: Address; projectId: Hex | null; demoAgent: Address | null };
  if (!cfg.projectId) throw new Error('No project registered yet. Run `npm run seed` in gatekeeper/.');
  return { projectId: cfg.projectId, demoAgent: cfg.demoAgent ?? undefined, registry: cfg.registry };
}
export const ZERO32 = `0x${'0'.repeat(64)}` as Hex;
export const explorer = (path: string) => `https://sepolia.arbiscan.io/${path}`;

export const REGISTRY_ABI = [
  {
    type: 'function',
    name: 'grantPermission',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'agent', type: 'address' },
      { name: 'file_ids', type: 'bytes32[]' },
      { name: 'expires_at', type: 'uint64' },
    ],
    outputs: [{ type: 'bytes32' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'revokePermission',
    inputs: [{ name: 'grant_id', type: 'bytes32' }],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'verifyPermission',
    inputs: [
      { name: 'grant_id', type: 'bytes32' },
      { name: 'file_id', type: 'bytes32' },
    ],
    outputs: [{ type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getActiveGrant',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'agent', type: 'address' },
    ],
    outputs: [{ type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getProjectOwner',
    inputs: [{ name: 'project_id', type: 'bytes32' }],
    outputs: [{ type: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'event',
    name: 'PermissionGranted',
    inputs: [
      { name: 'grant_id', type: 'bytes32', indexed: true },
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'agent', type: 'address', indexed: true },
      { name: 'expires_at', type: 'uint64', indexed: false },
      { name: 'file_count', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'PermissionRevoked',
    inputs: [
      { name: 'grant_id', type: 'bytes32', indexed: true },
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'revoked_at', type: 'uint64', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'AccessRequested',
    inputs: [
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'agent', type: 'address', indexed: true },
      { name: 'grant_id', type: 'bytes32', indexed: false },
      { name: 'file_id', type: 'bytes32', indexed: false },
      { name: 'allowed', type: 'bool', indexed: false },
      { name: 'timestamp', type: 'uint64', indexed: false },
    ],
  },
] as const;

export interface ProjectFile {
  path: string;
  fileId: Hex;
  size: number;
}

/**
 * The owner's file list comes from the gatekeeper, not the chain: the manifest is
 * encrypted and the browser has no master key. Ownership is proved with a wallet
 * signature, the same handshake the AI agent uses.
 */
export async function fetchProject(
  projectId: Hex,
  address: Address,
  signMessage: (message: string) => Promise<string>,
): Promise<{ projectName: string; files: ProjectFile[] }> {
  const nonceRes = await fetch(`${GATEKEEPER}/auth/nonce`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  if (!nonceRes.ok) throw new Error('Gatekeeper is not reachable. Start it with `npm run serve`.');
  const { nonce, message } = await nonceRes.json();

  const signature = await signMessage(message);

  const verifyRes = await fetch(`${GATEKEEPER}/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address, nonce, signature }),
  });
  if (!verifyRes.ok) throw new Error((await verifyRes.json()).error);
  const { token } = await verifyRes.json();

  const projectRes = await fetch(`${GATEKEEPER}/project?projectId=${projectId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!projectRes.ok) throw new Error((await projectRes.json()).error);
  return projectRes.json();
}
