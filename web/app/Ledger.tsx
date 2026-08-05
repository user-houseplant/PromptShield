'use client';

import { useEffect, useRef, useState } from 'react';
import { usePublicClient, useWatchContractEvent } from 'wagmi';
import type { Hex } from 'viem';
import { REGISTRY, REGISTRY_ABI, explorer, type ProjectFile } from '@/lib/chain';

export interface Decision {
  key: string;
  allowed: boolean;
  fileId: Hex;
  agent: string;
  timestamp: number;
  txHash: string;
  fresh: boolean;
}

/**
 * The ledger. Every allow and every deny, straight from contract events.
 *
 * Denials are set in stamp red at full confidence rather than muted like an error,
 * because a denial IS the product working. That inversion is the whole visual idea:
 * the thing most dashboards hide is the thing this one is proudest of.
 */
export function Ledger({ files, projectId }: { files: ProjectFile[]; projectId: Hex | null }) {
  const publicClient = usePublicClient();
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const seen = useRef(new Set<string>());

  const pathFor = (fileId: Hex) =>
    files.find((f) => f.fileId.toLowerCase() === fileId.toLowerCase())?.path ?? `${fileId.slice(0, 14)}…`;

  const add = (rows: Decision[]) => {
    const fresh = rows.filter((r) => !seen.current.has(r.key));
    if (!fresh.length) return;
    fresh.forEach((r) => seen.current.add(r.key));
    setDecisions((prev) => [...fresh, ...prev].sort((a, b) => b.timestamp - a.timestamp).slice(0, 60));
  };

  // Backfill so the ledger is never empty on load — a blank ledger reads as broken.
  useEffect(() => {
    if (!publicClient || !projectId) return;
    let cancelled = false;
    (async () => {
      const latest = await publicClient.getBlockNumber();
      const logs = await publicClient.getContractEvents({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        eventName: 'AccessRequested',
        args: { project_id: projectId },
        fromBlock: latest > 90_000n ? latest - 90_000n : 0n,
      });
      if (cancelled) return;
      add(
        logs.map((l) => ({
          key: `${l.transactionHash}-${l.logIndex}`,
          allowed: l.args.allowed as boolean,
          fileId: l.args.file_id as Hex,
          agent: l.args.agent as string,
          timestamp: Number(l.args.timestamp),
          txHash: l.transactionHash!,
          fresh: false,
        })),
      );
    })().catch((e) => {
      // Never swallow this. An empty ledger and a failed query look identical on
      // screen, and "0 decisions" during a demo is the worst possible ambiguity.
      if (!cancelled) setLoadError((e as Error).message.split('\n')[0]);
      console.error('[ledger] backfill failed', e);
    });
    return () => {
      cancelled = true;
    };
  }, [publicClient, projectId]);

  useWatchContractEvent({
    address: REGISTRY,
    abi: REGISTRY_ABI,
    eventName: 'AccessRequested',
    args: { project_id: projectId ?? undefined },
    enabled: !!projectId,
    onLogs: (logs) =>
      add(
        logs.map((l) => ({
          key: `${l.transactionHash}-${l.logIndex}`,
          allowed: l.args.allowed as boolean,
          fileId: l.args.file_id as Hex,
          agent: l.args.agent as string,
          timestamp: Number(l.args.timestamp),
          txHash: l.transactionHash!,
          fresh: true,
        })),
      ),
  });

  const denied = decisions.filter((d) => !d.allowed).length;

  return (
    <section className="flex min-h-0 flex-col">
      <header className="mb-5 flex items-baseline justify-between border-b border-hairline pb-3">
        <div>
          <h2 className="font-mono text-[13px] font-600 tracking-[0.18em] uppercase">Access ledger</h2>
          <p className="mt-1 text-[13px] text-slate">
            Every request, allowed or denied, written to Arbitrum. Nobody can edit this — including us.
          </p>
        </div>
        <div className="shrink-0 pl-6 text-right font-mono text-[11px] text-slate">
          <div>
            {decisions.length} decision{decisions.length === 1 ? '' : 's'}
          </div>
          <div className="text-deny">{denied} denied</div>
        </div>
      </header>

      {loadError ? (
        <p className="border-l-2 border-deny bg-surface px-4 py-3 font-mono text-[13px] text-deny">
          Could not read the ledger from Arbitrum: {loadError}
        </p>
      ) : decisions.length === 0 ? (
        <p className="font-mono text-[13px] text-slate">
          No requests yet. Point an agent at this project and its attempts appear here.
        </p>
      ) : (
        <ol className="ledger-ground min-h-0 flex-1 overflow-y-auto pr-1">
          {decisions.map((d) => (
            <li
              key={d.key}
              className={`flex items-center gap-4 border-b border-hairline/70 py-2 font-mono text-[13px] ${
                d.fresh ? 'stamp-in' : ''
              }`}
            >
              <span
                className={`w-[4.25rem] shrink-0 border px-1.5 py-0.5 text-center text-[10px] font-700 tracking-[0.14em] ${
                  d.allowed ? 'border-allow/40 text-allow' : 'border-deny/50 bg-deny text-white'
                }`}
              >
                {d.allowed ? 'ALLOW' : 'DENY'}
              </span>

              <span className="min-w-0 flex-1 truncate" title={pathFor(d.fileId)}>
                {pathFor(d.fileId)}
              </span>

              <span className="hidden shrink-0 text-slate sm:inline">{d.agent.slice(0, 6)}…</span>

              <time className="shrink-0 text-slate tabular-nums">
                {new Date(d.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </time>

              <a
                href={explorer(`tx/${d.txHash}`)}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-accent underline-offset-2 hover:underline"
                title="View this decision on Arbiscan"
              >
                tx
              </a>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
