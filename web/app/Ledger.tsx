'use client';

import { useEffect, useRef, useState, useMemo } from 'react';
import { usePublicClient, useWatchContractEvent } from 'wagmi';
import type { Hex } from 'viem';
import { REGISTRY, REGISTRY_ABI, explorer, type ProjectFile } from '@/lib/chain';
import { motion } from 'framer-motion';

export interface Decision {
  key: string;
  allowed: boolean;
  fileId: Hex;
  agent: string;
  timestamp: number;
  txHash: string;
  fresh: boolean;
}

export function Ledger({ files, projectId }: { files: ProjectFile[]; projectId: Hex | null }) {
  const publicClient = usePublicClient();
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'allow' | 'deny'>('all');
  const [search, setSearch] = useState('');
  const seen = useRef(new Set<string>());

  const pathFor = (fileId: Hex) =>
    files.find((f) => f.fileId.toLowerCase() === fileId.toLowerCase())?.path ?? `${fileId.slice(0, 14)}…`;

  const add = (rows: Decision[]) => {
    const fresh = rows.filter((r) => !seen.current.has(r.key));
    if (!fresh.length) return;
    fresh.forEach((r) => seen.current.add(r.key));
    setDecisions((prev) => [...fresh, ...prev].sort((a, b) => b.timestamp - a.timestamp).slice(0, 60));
  };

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

  const deniedCount = decisions.filter((d) => !d.allowed).length;
  const allowedCount = decisions.filter((d) => d.allowed).length;

  const filteredDecisions = useMemo(() => {
    return decisions.filter((d) => {
      const matchFilter =
        filter === 'all' ? true : filter === 'allow' ? d.allowed : !d.allowed;
      const path = pathFor(d.fileId).toLowerCase();
      const matchSearch = !search || path.includes(search.toLowerCase()) || d.agent.toLowerCase().includes(search.toLowerCase());
      return matchFilter && matchSearch;
    });
  }, [decisions, filter, search, files]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      className="vault-card p-6 flex min-h-[580px] flex-col"
    >
      <header className="mb-4 border-b border-[#192837]/10 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="rounded-full bg-[#7342E2]/15 text-[#7342E2] px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-wider">
              On-Chain Audit
            </span>
            <h2 className="font-heading mt-2 text-2xl font-bold tracking-tight text-[#192837]">
              Arbitrum Access Ledger
            </h2>
          </div>

          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className="rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 font-bold text-emerald-800">
              {allowedCount} ALLOWED
            </span>
            <span className="rounded-full bg-rose-50 border border-rose-200 px-3 py-1 font-bold text-rose-800">
              {deniedCount} DENIED
            </span>
          </div>
        </div>

        {/* Filter controls */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1 rounded-full bg-[#192837]/5 p-1 border border-[#192837]/10">
            {(['all', 'allow', 'deny'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setFilter(tab)}
                className={`rounded-full px-3.5 py-1 text-[12px] font-semibold capitalize transition-all ${
                  filter === tab
                    ? 'bg-[#7342E2] text-white shadow-sm'
                    : 'text-[#192837]/70 hover:text-[#192837]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="relative flex-1 max-w-[220px]">
            <input
              type="text"
              placeholder="Search file path..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-full bg-white border border-[#192837]/15 px-3.5 py-1.5 pl-8 text-[12px] text-[#192837] placeholder-[#192837]/40 outline-none focus:border-[#7342E2]"
            />
            <svg className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#192837]/40" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </div>
        </div>
      </header>

      {loadError ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 font-mono text-[12px] text-rose-700">
          Could not read ledger from Arbitrum: {loadError}
        </div>
      ) : filteredDecisions.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white border border-[#192837]/10 text-[#192837]/40 mb-3 shadow-sm">
            <svg className="h-7 w-7 text-[#192837]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
          <p className="font-heading text-[16px] font-bold text-[#192837]">No requests recorded yet</p>
          <p className="mt-1 text-[12px] text-[#192837]/60 max-w-[260px]">
            AI agent read attempts will land here live on Arbitrum Sepolia.
          </p>
        </div>
      ) : (
        <ol className="min-h-0 flex-1 overflow-y-auto space-y-2 pr-1">
          {filteredDecisions.map((d) => (
            <li
              key={d.key}
              className="flex items-center gap-3 rounded-2xl border border-[#192837]/10 bg-white p-3 transition-all hover:border-[#7342E2]/30 hover:shadow-md"
            >
              <span
                className={`flex h-6 min-w-[66px] items-center justify-center rounded-full px-2.5 text-[10px] font-extrabold tracking-wider ${
                  d.allowed ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-rose-100 text-rose-800 border border-rose-300'
                }`}
              >
                {d.allowed ? 'ALLOW' : 'DENY'}
              </span>

              <span className="min-w-0 flex-1 truncate font-mono text-[12px] font-semibold text-[#192837]" title={pathFor(d.fileId)}>
                {pathFor(d.fileId)}
              </span>

              <span className="hidden shrink-0 font-mono text-[11px] text-[#192837]/50 sm:inline">
                {d.agent.slice(0, 6)}…
              </span>

              <time className="shrink-0 font-mono text-[11px] text-[#192837]/60">
                {new Date(d.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </time>

              <a
                href={explorer(`tx/${d.txHash}`)}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 rounded-full bg-[#192837] px-2.5 py-1 font-mono text-[10px] font-bold text-white hover:bg-[#7342E2] transition-all"
                title="View on Arbiscan"
              >
                tx ↗
              </a>
            </li>
          ))}
        </ol>
      )}
    </motion.section>
  );
}
