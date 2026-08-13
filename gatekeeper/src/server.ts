/**
 * The gatekeeper HTTP service.
 *
 * This process is the only one that holds MASTER_KEY. The MCP server — which runs
 * beside the AI on the developer's machine — talks to it over HTTP and receives
 * plaintext, never keys. That separation is what makes "the agent never holds a key"
 * an architectural fact rather than a promise.
 *
 *   POST /auth/nonce    { address }                      -> { nonce, message }
 *   POST /auth/verify   { address, nonce, signature }     -> { token }
 *   GET  /files?projectId=            (Bearer token)      -> { files: string[] }
 *   GET  /file?projectId=&path=       (Bearer token)      -> { path, content }
 *   GET  /health
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import dotenv from 'dotenv';

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import { createPublicClient, createWalletClient, http, fallback, getAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';

import { AuditLogger } from '../../chain/src/audit.js';
import { Gatekeeper } from './gatekeeper.js';
import { SessionStore } from './session.js';
import { makeStorage } from './storage.js';
import { masterKeyFromHex } from './crypto.js';

const PORT = Number(process.env.GATEKEEPER_PORT ?? 8787);
const RPC = process.env.ARB_SEPOLIA_RPC_URL || 'https://arbitrum-sepolia.drpc.org';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required — see .env.example`);
  return v;
}

const relayerKey = required('RELAYER_PRIVATE_KEY');
const relayer = privateKeyToAccount((relayerKey.startsWith('0x') ? relayerKey : `0x${relayerKey}`) as Hex);

const transport = fallback([
  http(RPC),
  http('https://arbitrum-sepolia.drpc.org'),
  http('https://arbitrum-sepolia.blockpi.network/v1/rpc/public'),
]);

const publicClient = createPublicClient({ chain: arbitrumSepolia, transport });
const walletClient = createWalletClient({ account: relayer, chain: arbitrumSepolia, transport });
const registry = getAddress(required('POLICY_REGISTRY_ADDRESS'));

const audit = new AuditLogger({
  publicClient,
  walletClient,
  registry,
  onError: (_e, err, attempt) => console.error(`[audit] retry ${attempt}: ${err.message.split('\n')[0]}`),
});

const gatekeeper = new Gatekeeper({
  publicClient,
  registry,
  storage: makeStorage(),
  masterKey: masterKeyFromHex(required('MASTER_KEY')),
  audit,
});

const sessions = new SessionStore();

// ---------------------------------------------------------------------------

function send(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    // The dashboard is served from a different origin during development.
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const bearer = (req: IncomingMessage) => req.headers.authorization?.replace(/^Bearer /i, '');

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (url.pathname === '/health') {
    return send(res, 200, { ok: true, registry, relayer: relayer.address, pendingAudits: audit.pending });
  }

  // The dashboard reads the active project from here at runtime rather than baking
  // it in at build time. `npm run seed` mints a new project and rewrites .env, and a
  // build-time value silently leaves the UI pointed at the previous project — the UI
  // and the agent then disagree about which project they are talking about, and
  // grants appear to do nothing.
  if (url.pathname === '/config') {
    return send(res, 200, {
      registry,
      projectId: process.env.PROMPTSHIELD_PROJECT_ID ?? null,
      demoAgent: process.env.DEMO_AGENT_ADDRESS ?? null,
    });
  }

  if (req.method === 'POST' && url.pathname === '/auth/nonce') {
    const { address } = await readJson(req);
    if (!address) return send(res, 400, { error: 'address is required' });
    return send(res, 200, sessions.issueNonce(address));
  }

  if (req.method === 'POST' && url.pathname === '/auth/verify') {
    const { address, nonce, signature } = await readJson(req);
    try {
      const { token, expiresAt } = await sessions.verify(address, nonce, signature as Hex);
      return send(res, 200, { token, expiresAt });
    } catch (e) {
      return send(res, 401, { error: (e as Error).message });
    }
  }

  // Everything below requires an authenticated agent.
  const agent = sessions.resolve(bearer(req));
  if (!agent) return send(res, 401, { error: 'missing or expired session — call /auth/nonce then /auth/verify' });

  const projectId = url.searchParams.get('projectId') as Hex | null;
  if (!projectId) return send(res, 400, { error: 'projectId is required' });

  if (req.method === 'GET' && url.pathname === '/project') {
    try {
      return send(res, 200, await gatekeeper.listAllFiles(projectId, agent));
    } catch (e) {
      return send(res, 403, { error: (e as Error).message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/files') {
    return send(res, 200, { files: await gatekeeper.listAccessible(projectId, agent) });
  }

  if (req.method === 'GET' && url.pathname === '/file') {
    const path = url.searchParams.get('path');
    if (!path) return send(res, 400, { error: 'path is required' });

    const result = await gatekeeper.readFile(projectId, agent, path);
    return result.ok
      ? send(res, 200, { path: result.path, content: result.plaintext })
      : send(res, result.status, { error: result.reason });
  }

  return send(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
}

createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error('[error]', e);
    send(res, 500, { error: (e as Error).message });
  });
}).listen(PORT, () => {
  console.log(`gatekeeper listening on http://localhost:${PORT}`);
  console.log(`  registry ${registry}`);
  console.log(`  relayer  ${relayer.address}`);
});
