/**
 * Wallet-signature authentication. Implements Part 1 of `docs/03-REQUEST-FLOW.md`.
 *
 * The gatekeeper must know WHICH agent is asking, because permissions are per-agent.
 * There are no passwords: the agent proves control of its wallet by signing a
 * one-time nonce, and gets a short-lived session token in return.
 */
import { randomBytes } from 'node:crypto';
import { verifyMessage, getAddress, type Address } from 'viem';

const NONCE_TTL_MS = Number(process.env.NONCE_TTL_SECONDS ?? 300) * 1000;
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_SECONDS ?? 900) * 1000;

interface PendingNonce {
  address: Address;
  message: string;
  expiresAt: number;
}

interface Session {
  address: Address;
  expiresAt: number;
}

export class SessionStore {
  private nonces = new Map<string, PendingNonce>();
  private sessions = new Map<string, Session>();

  /** Returns the exact string the agent must sign — no client-side reconstruction. */
  issueNonce(rawAddress: string): { nonce: string; message: string; expiresAt: number } {
    const address = getAddress(rawAddress);
    const nonce = randomBytes(16).toString('hex');
    const message = [
      'PromptShield wants you to sign in.',
      `Address: ${address}`,
      `Nonce: ${nonce}`,
      `Issued: ${new Date().toISOString()}`,
    ].join('\n');

    const expiresAt = Date.now() + NONCE_TTL_MS;
    this.nonces.set(nonce, { address, message, expiresAt });
    this.sweep();
    return { nonce, message, expiresAt };
  }

  async verify(rawAddress: string, nonce: string, signature: `0x${string}`) {
    const pending = this.nonces.get(nonce);

    // Consumed on first use whether or not verification succeeds. A nonce that
    // survived a failed attempt could be replayed by whoever captured the signature.
    this.nonces.delete(nonce);

    if (!pending) throw new Error('unknown or already-used nonce');
    if (Date.now() > pending.expiresAt) throw new Error('nonce expired');

    const address = getAddress(rawAddress);
    if (address !== pending.address) throw new Error('nonce was issued to a different address');

    const valid = await verifyMessage({ address, message: pending.message, signature });
    if (!valid) throw new Error('signature does not match address');

    const token = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    this.sessions.set(token, { address, expiresAt });
    return { token, address, expiresAt };
  }

  /** Returns the authenticated agent address, or null. */
  resolve(token: string | undefined): Address | null {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    return session.address;
  }

  private sweep() {
    const now = Date.now();
    for (const [k, v] of this.nonces) if (now > v.expiresAt) this.nonces.delete(k);
    for (const [k, v] of this.sessions) if (now > v.expiresAt) this.sessions.delete(k);
  }
}
