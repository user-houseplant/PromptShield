/**
 * Drives the MCP server exactly as Claude Code would: spawns it over stdio, speaks
 * real MCP, and calls the tools.
 *
 * Grants and revocations are issued out-of-band between steps — as a human would from
 * the dashboard — so the agent is never told anything changed. It simply asks again
 * and gets a different answer, which is the entire point.
 *
 * Requires the gatekeeper to be running (`npm run serve` in gatekeeper/).
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: join(ROOT, '.env') });

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let failures = 0;
const pass = (m: string) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const fail = (m: string) => {
  console.log(`  \x1b[31m✗\x1b[0m ${m}`);
  failures++;
};

/** Runs the owner-side grant/revoke scripts, as a developer would from the UI. */
const owner = (args: string[]) =>
  execFileSync('npm', ['run', '--silent', ...args], { cwd: join(ROOT, 'gatekeeper'), encoding: 'utf8' });

async function main() {
  const transport = new StdioClientTransport({
    command: 'npx',
    args: ['tsx', join(ROOT, 'mcp/src/index.ts')],
    env: { ...process.env } as Record<string, string>,
  });
  const client = new Client({ name: 'promptshield-e2e', version: '0.1.0' });
  await client.connect(transport);

  try {
    console.log('\n\x1b[1m1. Tool discovery\x1b[0m');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    names.join(',') === 'list_accessible_files,read_file'
      ? pass(`agent sees exactly: ${names.join(', ')}`)
      : fail(`unexpected tools: ${names.join(', ')}`);

    const callText = async (name: string, args: Record<string, unknown> = {}) => {
      const res = (await client.callTool({ name, arguments: args })) as {
        content: { type: string; text: string }[];
        isError?: boolean;
      };
      return { text: res.content.map((c) => c.text).join('\n'), isError: !!res.isError };
    };

    // ---- beat 1: nothing granted -----------------------------------------
    console.log('\n\x1b[1m2. Before any grant\x1b[0m');
    owner(['revoke']); // ensure a clean slate even on a re-run

    const listed = await callText('list_accessible_files');
    listed.text.includes('No files are currently readable')
      ? pass('list_accessible_files reveals nothing — not even the file tree')
      : fail(`leaked file listing: ${listed.text}`);

    const denied = await callText('read_file', { path: 'src/auth/login.ts' });
    denied.isError && denied.text.includes('Access denied')
      ? pass(denied.text.trim())
      : fail(`expected denial, got: ${denied.text}`);

    // ---- grant ------------------------------------------------------------
    console.log('\n\x1b[1m3. Owner grants src/auth for 10 minutes\x1b[0m');
    owner(['grant', 'src/auth', '10']);
    pass('grant issued out-of-band — the agent was not notified');

    const nowListed = await callText('list_accessible_files');
    nowListed.text.includes('src/auth/login.ts') && !nowListed.text.includes('billing')
      ? pass('list now shows the 2 auth files, and still hides billing')
      : fail(`unexpected listing: ${nowListed.text}`);

    // ---- beat 2: allowed --------------------------------------------------
    console.log('\n\x1b[1m4. Agent reads a granted file\x1b[0m');
    const allowed = await callText('read_file', { path: 'src/auth/login.ts' });
    !allowed.isError && allowed.text.includes('export async function login')
      ? pass(`decrypted ${allowed.text.split('\n')[0]}`)
      : fail(`expected file contents, got: ${allowed.text}`);

    // ---- beat 3: the money shot ------------------------------------------
    console.log('\n\x1b[1m5. Agent reads .env — grant is live and unexpired\x1b[0m');
    const env = await callText('read_file', { path: '.env' });
    if (!env.isError || env.text.includes('sk_demo')) {
      fail(`SECRET LEAKED: ${env.text}`);
    } else {
      pass(env.text.trim());
    }

    const billing = await callText('read_file', { path: 'src/billing/stripe.ts' });
    billing.isError ? pass('src/billing/stripe.ts also denied') : fail('billing file was readable');

    // ---- beat 4: revoke ---------------------------------------------------
    console.log('\n\x1b[1m6. Owner revokes; agent retries the file it just read\x1b[0m');
    owner(['revoke']);
    const afterRevoke = await callText('read_file', { path: 'src/auth/login.ts' });
    afterRevoke.isError && !afterRevoke.text.includes('export async function')
      ? pass(afterRevoke.text.trim())
      : fail(`file still readable after revoke: ${afterRevoke.text}`);
  } finally {
    await client.close();
  }

  console.log(failures === 0 ? '\n\x1b[32mMCP E2E PASSED\x1b[0m\n' : `\n\x1b[31mMCP E2E FAILED\x1b[0m — ${failures}\n`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('\n\x1b[31mCRASHED\x1b[0m', e);
  process.exit(1);
});
