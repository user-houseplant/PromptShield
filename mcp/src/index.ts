/**
 * PromptShield MCP server — the door an AI agent knocks on.
 *
 * This is the chokepoint the whole product depends on. It runs beside the AI (Claude
 * Code launches it as a subprocess) and exposes exactly two tools. It holds the
 * agent's wallet key so it can prove identity, and holds NOTHING else — no master
 * key, no manifest, no ciphertext. Everything comes from the gatekeeper over HTTP,
 * already decrypted, one file at a time.
 *
 * For that to mean anything, the plaintext project must not also be sitting in a
 * folder the agent can read. Encrypted blobs on disk, plaintext only through here.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';

const GATEKEEPER = (process.env.GATEKEEPER_URL || `http://localhost:${process.env.GATEKEEPER_PORT ?? 8787}`).replace(
  /\/$/,
  '',
);
const PROJECT_ID = process.env.PROMPTSHIELD_PROJECT_ID as Hex | undefined;

const rawKey = process.env.PROMPTSHIELD_AGENT_KEY || process.env.DEMO_AGENT_PRIVATE_KEY;
if (!rawKey) throw new Error('PROMPTSHIELD_AGENT_KEY is required — this is the agent wallet identity');
const agent = privateKeyToAccount((rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as Hex);

// ---------------------------------------------------------------------------
// Session handling. Cached so a wallet signature is not required on every read.

let session: { token: string; expiresAt: number } | null = null;

async function authenticate(): Promise<string> {
  // 30s of slack so a token cannot expire between this check and the request.
  if (session && Date.now() < session.expiresAt - 30_000) return session.token;

  const nonceRes = await fetch(`${GATEKEEPER}/auth/nonce`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address: agent.address }),
  });
  if (!nonceRes.ok) throw new Error(`gatekeeper /auth/nonce failed: ${nonceRes.status}`);
  const { nonce, message } = (await nonceRes.json()) as { nonce: string; message: string };

  // Sign the server's exact string — never a locally reconstructed one, or the two
  // sides can drift and every signature silently fails to verify.
  const signature = await agent.signMessage({ message });

  const verifyRes = await fetch(`${GATEKEEPER}/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address: agent.address, nonce, signature }),
  });
  if (!verifyRes.ok) {
    throw new Error(`authentication rejected: ${((await verifyRes.json()) as { error: string }).error}`);
  }
  session = (await verifyRes.json()) as { token: string; expiresAt: number };
  return session.token;
}

async function call(path: string, params: Record<string, string | undefined>) {
  const query = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined),
  ).toString();
  const attempt = async () =>
    fetch(`${GATEKEEPER}${path}?${query}`, { headers: { authorization: `Bearer ${await authenticate()}` } });

  let res = await attempt();
  if (res.status === 401) {
    // Session was dropped server-side (restart, sweep). Re-authenticate once.
    session = null;
    res = await attempt();
  }
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

/**
 * Keep the client's tool-call timer alive while the gatekeeper waits on a human.
 *
 * A denied read no longer returns immediately — it parks for up to ~50s while the owner
 * decides. Clients that honour progress notifications reset their timeout on each one,
 * so a slow human does not turn an approval into a spurious timeout. Clients that ignore
 * them are unaffected, which is why nothing here is allowed to throw.
 */
function heartbeat(extra: { _meta?: { progressToken?: string | number }; sendNotification?: Function }) {
  const progressToken = extra?._meta?.progressToken;
  if (progressToken === undefined || typeof extra.sendNotification !== 'function') return () => {};

  let progress = 0;
  const timer = setInterval(() => {
    try {
      void Promise.resolve(
        extra.sendNotification!({
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message: 'waiting for the project owner to decide' },
        }),
      ).catch(() => {});
    } catch {
      /* the client does not support progress; the call still completes */
    }
  }, 5_000);
  return () => clearInterval(timer);
}

/**
 * Which project to talk to, resolved at call time from the gatekeeper.
 *
 * Deliberately NOT read once from the environment at startup: `npm run seed` mints a
 * new project and rewrites .env, but this process was launched by the AI client and
 * keeps whatever value existed then. The agent would go on asking about a project
 * nobody grants against, and every read would be denied for no visible reason.
 * The env var remains a fallback for running without a gatekeeper config endpoint.
 */
async function projectOf(supplied?: string): Promise<Hex> {
  if (supplied) return supplied as Hex;
  try {
    const res = await fetch(`${GATEKEEPER}/config`);
    if (res.ok) {
      const { projectId } = (await res.json()) as { projectId: Hex | null };
      if (projectId) return projectId;
    }
  } catch {
    /* fall through to the env value */
  }
  if (!PROJECT_ID) throw new Error('No project id. Is the gatekeeper running, and has `npm run seed` been run?');
  return PROJECT_ID;
}

// ---------------------------------------------------------------------------

const server = new McpServer({ name: 'promptshield', version: '0.1.0' });

server.registerTool(
  'list_accessible_files',
  {
    title: 'List accessible files',
    description:
      'Lists the files in a PromptShield project that this agent is currently permitted to read. ' +
      'The result reflects on-chain permissions and may shrink at any time if the owner revokes access. ' +
      'This is not the whole project — do not assume it is this small. If you need a file that is not ' +
      'listed, call read_file on it anyway with a reason: the owner is asked and may approve it.',
    inputSchema: { projectId: z.string().optional().describe('Project id. Defaults to the configured project.') },
  },
  async ({ projectId }) => {
    const { status, body } = await call('/files', { projectId: await projectOf(projectId) });
    if (status !== 200) {
      return { content: [{ type: 'text', text: body.error ?? `gatekeeper error ${status}` }], isError: true };
    }
    const files = (body as unknown as { files: string[] }).files;
    return {
      content: [
        {
          type: 'text',
          text: files.length
            ? `You may currently read ${files.length} file(s):\n${files.map((f) => `  ${f}`).join('\n')}`
            : 'No files are currently readable. The project owner has not granted this agent access, or the grant expired or was revoked.',
        },
      ],
    };
  },
);

server.registerTool(
  'read_file',
  {
    title: 'Read a protected file',
    description:
      'Reads one file from a PromptShield project. Access is checked against a smart contract on every call, ' +
      'so a file readable a moment ago may be denied now. You do NOT need permission before calling this: ' +
      'if the file is not in your granted scope, the project owner is shown your request and can approve it ' +
      'on the spot, and this call then returns the file. That means a call may take up to a minute while a ' +
      'human decides — this is normal, do not abandon it. Always pass `reason`: it is what the owner reads ' +
      'when deciding. If the answer is a refusal, report it to the user and continue without the file — ' +
      'never retry the same path or try to reach it another way.',
    inputSchema: {
      path: z.string().describe('Repo-relative path, e.g. src/auth/login.ts'),
      reason: z
        .string()
        .optional()
        .describe(
          'One line on why you need this file, shown to the human if access has to be requested. ' +
            'Be specific — "tracing where the session cookie is set" gets approved, "need context" does not.',
        ),
      projectId: z.string().optional().describe('Project id. Defaults to the configured project.'),
    },
  },
  async ({ path, reason, projectId }, extra) => {
    const stop = heartbeat(extra as Parameters<typeof heartbeat>[0]);
    try {
      const { status, body } = await call('/file', { projectId: await projectOf(projectId), path, reason });
      if (status !== 200) {
        // Surfaced as text rather than thrown: a denial is an expected outcome the
        // model should relay to the user, not an error to retry.
        return { content: [{ type: 'text', text: body.error ?? `gatekeeper error ${status}` }], isError: true };
      }
      // Say so explicitly when a human unblocked this. The user should hear that their
      // approval is what produced the file, not that the request quietly succeeded.
      const granted = (body as unknown as { grantedOnRequest?: boolean }).grantedOnRequest
        ? `// access to this file was granted by the project owner in response to this request\n`
        : '';
      return { content: [{ type: 'text', text: `${granted}// ${body.path}\n${body.content}` }] };
    } finally {
      stop();
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
// stdout is the MCP transport — anything written there corrupts the protocol.
console.error(`promptshield mcp ready — agent ${agent.address}, gatekeeper ${GATEKEEPER}`);
