/**
 * The request queue's job is to protect the human from the agent as much as the other
 * way round: an agent in a retry loop must not be able to multiply itself on the owner's
 * screen, and a refusal must stick without being re-asked every turn.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Address, Hex } from 'viem';
import { RequestQueue, awaitVerdict } from './requests.js';

const PROJECT = `0x${'11'.repeat(32)}` as Hex;
const AGENT = '0x1111111111111111111111111111111111111111' as Address;
const FILE = `0x${'22'.repeat(32)}` as Hex;

const open = (queue: RequestQueue, path = '.env') =>
  queue.open({ projectId: PROJECT, agent: AGENT, path, fileId: FILE, reason: 'because' });

test('a retried path reuses one card instead of stacking', () => {
  const queue = new RequestQueue();
  const first = open(queue);
  const second = open(queue);

  assert.equal(first.kind, 'opened');
  assert.equal(second.kind, 'opened');
  assert.equal((first as { request: { id: string } }).request.id, (second as { request: { id: string } }).request.id);
  assert.equal(queue.list(PROJECT).length, 1);
});

test('a refusal puts the same path in cooldown', () => {
  const queue = new RequestQueue();
  const opened = open(queue);
  assert.equal(opened.kind, 'opened');

  queue.resolve((opened as { request: { id: string } }).request.id, 'denied');
  assert.equal(queue.list(PROJECT).length, 0);
  assert.equal(open(queue).kind, 'cooldown');

  // A different file is unaffected — the cooldown is per path, not per agent.
  assert.equal(open(queue, 'src/index.ts').kind, 'opened');
});

test('approval on-chain releases the waiter without anyone calling the queue', async () => {
  const queue = new RequestQueue();
  const opened = open(queue) as { request: Parameters<typeof awaitVerdict>[1] };

  let allowed = false;
  setTimeout(() => {
    allowed = true;
  }, 50);

  assert.equal(await awaitVerdict(queue, opened.request, async () => allowed), 'approved');
});

test('a human refusal ends the wait immediately', async () => {
  const queue = new RequestQueue();
  const opened = open(queue) as { request: { id: string } & Parameters<typeof awaitVerdict>[1] };

  setTimeout(() => queue.resolve(opened.request.id, 'denied'), 20);

  const started = Date.now();
  assert.equal(await awaitVerdict(queue, opened.request, async () => false), 'denied');
  assert.ok(Date.now() - started < 1_000, 'should not have waited for the chain poll');
});

test('a console that has not polled is treated as absent', () => {
  const queue = new RequestQueue();
  assert.equal(queue.consoleConnected(), false);
  queue.noteConsolePoll();
  assert.equal(queue.consoleConnected(), true);
});
