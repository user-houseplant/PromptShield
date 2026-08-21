'use client';

import { useEffect, useRef } from 'react';
import { usePublicClient } from 'wagmi';
import type { Abi, Address, ContractEventName, GetContractEventsReturnType } from 'viem';

/** How far back the first read looks. Matches the window the dashboard used before. */
const BACKFILL_BLOCKS = 90_000n;

/** Arbitrum blocks are sub-second, but decisions are rare and the public RPC is stingy. */
const DEFAULT_POLL_MS = 5_000;

/**
 * Follow a contract event: one backfill, then a tail that keeps arriving on its own.
 *
 * This deliberately does not use wagmi's `useWatchContractEvent`. That hook asks viem to
 * watch, and viem's first move is `eth_newFilter` — a filter id that lives on whichever
 * upstream node answered. The dashboard's transport is a `fallback` over three public
 * RPCs, so the moment one of them rate-limits (Arbitrum's public endpoint 429s readily
 * under this app's polling), the next `eth_getFilterChanges` is routed to a *different*
 * node, which has never heard of that filter id. Providers report that as a plain
 * -32000, not the `InvalidInputRpcError` viem re-initializes on, so the watcher keeps
 * polling a dead filter forever: no more logs until the page is reloaded and the
 * backfill runs again.
 *
 * Polling a block range is stateless by comparison. Any node in the fallback can answer
 * any tick, a failed tick leaves the cursor untouched so the next one re-reads the same
 * range, and nothing is lost.
 */
export function useEventTail<
  const abi extends Abi | readonly unknown[],
  eventName extends ContractEventName<abi>,
>({
  address,
  abi,
  eventName,
  args,
  enabled = true,
  pollMs = DEFAULT_POLL_MS,
  onLogs,
  onError,
}: {
  address?: Address;
  abi: abi;
  eventName: eventName;
  /** Indexed-argument filter, e.g. `{ project_id: projectId }`. */
  args?: Record<string, unknown>;
  enabled?: boolean;
  pollMs?: number;
  /** `initial` marks the one-off backfill, so callers can tell history from live rows. */
  onLogs: (logs: GetContractEventsReturnType<abi, eventName>, initial: boolean) => void;
  onError?: (error: Error) => void;
}) {
  const publicClient = usePublicClient();

  // Callbacks are re-created every render by every caller. Held in refs so the poll
  // loop is not torn down and re-backfilled on each parent render.
  const onLogsRef = useRef(onLogs);
  const onErrorRef = useRef(onError);
  onLogsRef.current = onLogs;
  onErrorRef.current = onError;

  // Same reason: an inline `args` object is a new identity each render, so the effect
  // keys off its contents instead.
  const argsKey = JSON.stringify(args ?? null);

  useEffect(() => {
    if (!publicClient || !address || !enabled) return;

    let cancelled = false;
    let inFlight = false;
    /** Highest block already handed to `onLogs`. */
    let cursor: bigint | null = null;

    const read = async (fromBlock: bigint, toBlock: bigint, initial: boolean) => {
      const logs = await publicClient.getContractEvents({
        address,
        abi,
        eventName,
        args,
        fromBlock,
        toBlock,
      } as never);
      if (cancelled) return;
      // Called even when empty: a quiet tick is how a caller learns the chain is
      // reachable again after a failed one.
      onLogsRef.current(logs as GetContractEventsReturnType<abi, eventName>, initial);
    };

    const tick = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        // Left on viem's default cache, so two tails on the same client share one
        // block-number request instead of each spending one against a rate-limited RPC.
        // A stale value only means this tick stops short and the next one catches up.
        const latest = await publicClient.getBlockNumber();
        if (cancelled) return;

        if (cursor === null) {
          await read(latest > BACKFILL_BLOCKS ? latest - BACKFILL_BLOCKS : 0n, latest, true);
        } else if (latest > cursor) {
          await read(cursor + 1n, latest, false);
        } else {
          return; // No new blocks; leave the cursor where it is.
        }
        // Only advanced after a successful read, so a failed tick re-reads the range
        // rather than skipping over whatever happened in it.
        if (!cancelled) cursor = latest;
      } catch (error) {
        if (!cancelled) onErrorRef.current?.(error as Error);
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicClient, address, eventName, argsKey, enabled, pollMs]);
}
