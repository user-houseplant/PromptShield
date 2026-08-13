/**
 * Audit-log writer for the relayer wallet.
 *
 * Every access decision must reach the chain, but the agent must never wait for a
 * block — so writes are fire-and-forget. That combination is exactly what breaks
 * naive transaction sending: viem fetches the account nonce per call, so two writes
 * issued before the first is mined both claim the same nonce and the loser is
 * rejected with "nonce too low". The dropped transaction is an access event that
 * really happened and was never recorded — a hole in the guarantee this project sells.
 *
 * Two mechanisms close it:
 *   1. Writes are serialized through a promise chain, with the nonce tracked locally
 *      and incremented per send rather than re-read from the node.
 *   2. Failures retry with a refreshed nonce, since a reorg or an external send from
 *      the same key can invalidate the local counter.
 */
import type { Address, Hex, PublicClient, WalletClient } from 'viem';
import { POLICY_REGISTRY_ABI } from './abi.js';

export interface AuditEvent {
  projectId: Hex;
  agent: Address;
  fileId: Hex;
}

export interface AuditLoggerOptions {
  publicClient: PublicClient;
  walletClient: WalletClient;
  registry: Address;
  maxRetries?: number;
  onError?: (event: AuditEvent, error: Error, attempt: number) => void;
  /** Fired once a write is mined. Useful for metrics and for proving no event was dropped. */
  onSent?: (event: AuditEvent, hash: Hex, status: 'success' | 'reverted') => void;
}

export class AuditLogger {
  private chain: Promise<void> = Promise.resolve();
  private nextNonce: number | null = null;
  private inFlight = 0;

  constructor(private readonly opts: AuditLoggerOptions) {}

  /** Number of writes not yet confirmed. */
  get pending(): number {
    return this.inFlight;
  }

  /**
   * Queue an access event. Returns immediately — callers must not await this on the
   * read path, or the agent starts waiting on block time.
   */
  log(event: AuditEvent): void {
    this.inFlight++;
    this.chain = this.chain
      .then(() => this.send(event))
      .catch(() => {})
      .finally(() => {
        this.inFlight--;
      });
  }

  /** Awaits every queued write. For tests and shutdown, never for a file read. */
  async flush(): Promise<void> {
    await this.chain;
  }

  private async send(event: AuditEvent): Promise<void> {
    const maxRetries = this.opts.maxRetries ?? 3;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        if (this.nextNonce === null) {
          this.nextNonce = await this.opts.publicClient.getTransactionCount({
            address: this.opts.walletClient.account!.address,
            blockTag: 'pending',
          });
        }
        const hash = await this.opts.walletClient.writeContract({
          address: this.opts.registry,
          abi: POLICY_REGISTRY_ABI,
          functionName: 'requestAccess',
          args: [event.projectId, event.agent, event.fileId],
          nonce: this.nextNonce,
          account: this.opts.walletClient.account!,
          chain: this.opts.walletClient.chain,
        });
        this.nextNonce++;
        const receipt = await this.opts.publicClient.waitForTransactionReceipt({ hash });
        this.opts.onSent?.(event, hash, receipt.status);

        // A mined-but-reverted transaction still produces a receipt, so this must be
        // checked explicitly — otherwise a dropped access event looks like a success.
        // Observed cause: public RPC endpoints are load-balanced, so an estimateGas
        // issued moments after registerProject can hit a node that has not caught up
        // and reverts with ProjectNotFound. A dedicated endpoint makes this rare;
        // retrying makes it harmless.
        if (receipt.status === 'reverted') {
          throw new Error(`audit tx ${hash} reverted on-chain`);
        }
        return;
      } catch (error) {
        // The local counter is now untrustworthy — drop it so the next attempt
        // re-reads from the node rather than compounding the mistake.
        this.nextNonce = null;
        this.opts.onError?.(event, error as Error, attempt);
        if (attempt === maxRetries) return;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }
}
