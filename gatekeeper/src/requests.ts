/**
 * Pending access requests — the queue between "the chain said no" and "a human decided".
 *
 * Without this, the owner has to guess the agent's file list up front. Guess short and
 * the agent hits a wall mid-task; the human then grants and the agent re-reasons its way
 * back to where it was, paying for the whole context again. So a denial no longer ends
 * the call: it parks, raises a card on the console, and resumes the *same* tool call if
 * a human says yes. The agent experiences one slow read instead of a failure.
 *
 * This queue is deliberately in memory and off-chain. It holds no decision — only the
 * fact that someone is currently waiting for one. The decision is still a grant
 * transaction, and the denial that started it is still written to the audit log the
 * instant it happens. Putting the queue on-chain would mean the relayer paying gas
 * every time an agent guesses wrong, which is a bill an agent in a retry loop writes
 * for you.
 */
import { randomBytes } from 'node:crypto';
import type { Address, Hex } from 'viem';

/** How long the agent's HTTP call is held open. Must stay under the MCP client's tool timeout. */
const WAIT_MS = Number(process.env.REQUEST_WAIT_SECONDS ?? 50) * 1000;
/** How long the card stays actionable — longer than the wait, so an owner who was away can still approve. */
const TTL_MS = Number(process.env.REQUEST_TTL_SECONDS ?? 300) * 1000;
/** After a human says no, the same ask is refused without re-interrupting them. */
const COOLDOWN_MS = Number(process.env.DENY_COOLDOWN_SECONDS ?? 180) * 1000;
/** A console that has not polled within this window is treated as nobody watching. */
const CONSOLE_IDLE_MS = 30_000;
const POLL_MS = 1_500;

const MAX_PER_AGENT = 10;
const MAX_TOTAL = 100;

export type RequestState = 'pending' | 'approved' | 'denied' | 'expired';

export interface AccessRequest {
  id: string;
  projectId: Hex;
  agent: Address;
  path: string;
  fileId: Hex;
  /** The agent's stated justification. Shown to the human — it is most of what they decide on. */
  reason: string | null;
  createdAt: number;
  /** When the agent stops waiting. The card outlives this. */
  waitUntil: number;
  expiresAt: number;
  state: RequestState;
}

export type OpenResult =
  | { kind: 'opened'; request: AccessRequest }
  | { kind: 'cooldown'; until: number }
  | { kind: 'flooded' };

const keyOf = (projectId: Hex, agent: Address, path: string) => `${projectId}:${agent.toLowerCase()}:${path}`;

export class RequestQueue {
  private byId = new Map<string, AccessRequest>();
  /** dedupe key -> request id, so an agent retrying the same path does not stack cards. */
  private open_ = new Map<string, string>();
  private cooldowns = new Map<string, number>();
  private waiters = new Map<string, Set<(state: RequestState) => void>>();
  private lastConsolePoll = 0;

  get waitMs() {
    return WAIT_MS;
  }

  /**
   * Whether anyone is looking at the console.
   *
   * If nobody is, parking the agent for 50s buys nothing — there is no human to say
   * yes, and the agent just burns wall clock before the same denial arrives anyway.
   */
  consoleConnected() {
    return Date.now() - this.lastConsolePoll < CONSOLE_IDLE_MS;
  }

  noteConsolePoll() {
    this.lastConsolePoll = Date.now();
  }

  open(input: {
    projectId: Hex;
    agent: Address;
    path: string;
    fileId: Hex;
    reason?: string | null;
  }): OpenResult {
    this.sweep();
    const key = keyOf(input.projectId, input.agent, input.path);

    const cooling = this.cooldowns.get(key);
    if (cooling && cooling > Date.now()) return { kind: 'cooldown', until: cooling };

    // Already asking for this exact file: extend the existing card rather than raise a
    // second one. An agent that retries should not be able to multiply itself on screen.
    const existingId = this.open_.get(key);
    const existing = existingId ? this.byId.get(existingId) : undefined;
    if (existing && existing.state === 'pending') {
      existing.waitUntil = Date.now() + WAIT_MS;
      if (input.reason && !existing.reason) existing.reason = input.reason;
      return { kind: 'opened', request: existing };
    }

    const pending = [...this.byId.values()].filter((r) => r.state === 'pending');
    if (pending.length >= MAX_TOTAL) return { kind: 'flooded' };
    if (pending.filter((r) => r.agent.toLowerCase() === input.agent.toLowerCase()).length >= MAX_PER_AGENT) {
      return { kind: 'flooded' };
    }

    const now = Date.now();
    const request: AccessRequest = {
      id: randomBytes(8).toString('hex'),
      projectId: input.projectId,
      agent: input.agent,
      path: input.path,
      fileId: input.fileId,
      reason: input.reason?.slice(0, 400) || null,
      createdAt: now,
      waitUntil: now + WAIT_MS,
      expiresAt: now + TTL_MS,
      state: 'pending',
    };
    this.byId.set(request.id, request);
    this.open_.set(key, request.id);
    return { kind: 'opened', request };
  }

  /** Cards the owner should see, newest last so the list does not jump around. */
  list(projectId: Hex): AccessRequest[] {
    this.sweep();
    return [...this.byId.values()]
      .filter((r) => r.state === 'pending' && r.projectId === projectId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): AccessRequest | undefined {
    return this.byId.get(id);
  }

  /**
   * Settle a request and release whoever is parked on it.
   *
   * A human "no" also starts a cooldown: otherwise the agent asks again on its next
   * turn and the owner is interrupted by the same card forever.
   */
  resolve(id: string, state: Exclude<RequestState, 'pending'>): boolean {
    const request = this.byId.get(id);
    if (!request || request.state !== 'pending') return false;

    request.state = state;
    const key = keyOf(request.projectId, request.agent, request.path);
    this.open_.delete(key);
    if (state === 'denied') this.cooldowns.set(key, Date.now() + COOLDOWN_MS);

    this.waiters.get(id)?.forEach((cb) => cb(state));
    this.waiters.delete(id);
    return true;
  }

  onSettled(id: string, cb: (state: RequestState) => void): () => void {
    if (!this.waiters.has(id)) this.waiters.set(id, new Set());
    this.waiters.get(id)!.add(cb);
    return () => this.waiters.get(id)?.delete(cb);
  }

  private sweep() {
    const now = Date.now();
    for (const [id, r] of this.byId) {
      if (r.state === 'pending' && now > r.expiresAt) this.resolve(id, 'expired');
      // Keep settled entries briefly so a late poll still sees the outcome, then drop.
      if (r.state !== 'pending' && now > r.expiresAt + 60_000) this.byId.delete(id);
    }
    for (const [k, until] of this.cooldowns) if (now > until) this.cooldowns.delete(k);
  }
}

/**
 * Park until the request is settled by a human, by the chain, or by the clock.
 *
 * `isAllowed` re-asks the contract. It must NOT write to the audit log — this runs on a
 * timer, and an audit entry per poll would bury the real decisions in noise.
 *
 * Approval needs no callback from the dashboard: the owner sends a grant transaction and
 * the chain flipping is the signal. The deny endpoint only exists to end the wait early,
 * so a human "no" is instant instead of a 50-second silence.
 */
export async function awaitVerdict(
  queue: RequestQueue,
  request: AccessRequest,
  isAllowed: () => Promise<boolean>,
): Promise<RequestState> {
  return new Promise<RequestState>((resolve) => {
    let done = false;
    const finish = (state: RequestState) => {
      if (done) return;
      done = true;
      unsubscribe();
      clearInterval(timer);
      clearTimeout(deadline);
      resolve(state);
    };

    const unsubscribe = queue.onSettled(request.id, finish);

    const timer = setInterval(() => {
      isAllowed()
        .then((allowed) => {
          if (allowed && !done) {
            queue.resolve(request.id, 'approved');
            finish('approved');
          }
        })
        // A transient RPC failure must not end the wait — the next tick retries.
        .catch(() => {});
    }, POLL_MS);

    const deadline = setTimeout(() => finish('pending'), Math.max(0, request.waitUntil - Date.now()));
  });
}
