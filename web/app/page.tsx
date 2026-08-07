'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  useAccount,
  useConnect,
  useDisconnect,
  useReadContract,
  useSignMessage,
  useWriteContract,
  usePublicClient,
  useWatchContractEvent,
} from 'wagmi';
import { useWaitForTransactionReceipt } from 'wagmi';
import type { Address, Hex } from 'viem';
import {
  REGISTRY,
  REGISTRY_ABI,
  ZERO32,
  explorer,
  fetchConfig,
  fetchProject,
  fetchScope,
  type AccessRequest,
  type ProjectFile,
} from '@/lib/chain';
import { Ledger } from './Ledger';
import { Requests } from './Requests';

const short = (v?: string, head = 6, tail = 4) => (v ? `${v.slice(0, head)}…${v.slice(-tail)}` : '');

export default function Console() {
  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();
  const publicClient = usePublicClient();

  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [projectName, setProjectName] = useState('');
  /** Gatekeeper session, kept after unlock so access requests can be polled. */
  const [token, setToken] = useState<string | null>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [agent, setAgent] = useState<string>('');
  const [projectId, setProjectId] = useState<Hex | null>(null);
  const [minutes, setMinutes] = useState(10);
  const [error, setError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  // Ask the gatekeeper which project is live, rather than trusting a build-time
  // value that `npm run seed` silently invalidates.
  useEffect(() => {
    fetchConfig()
      .then((cfg) => {
        setProjectId(cfg.projectId);
        setAgent((a) => a || cfg.demoAgent || '');
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  const { data: owner } = useReadContract({
    address: REGISTRY,
    abi: REGISTRY_ABI,
    functionName: 'getProjectOwner',
    args: [projectId!],
    query: { enabled: !!projectId },
  });

  const agentValid = /^0x[a-fA-F0-9]{40}$/.test(agent);
  const { data: grantId, refetch: refetchGrant } = useReadContract({
    address: REGISTRY,
    abi: REGISTRY_ABI,
    functionName: 'getActiveGrant',
    args: [projectId!, agent as Address],
    query: { enabled: agentValid && !!projectId, refetchInterval: 4000 },
  });

  const activeGrant = grantId && grantId !== ZERO32 ? (grantId as Hex) : null;
  const isOwner = !!owner && !!address && (owner as string).toLowerCase() === address.toLowerCase();

  /**
   * Revocation is a flag on the grant, not a deletion — deleting would orphan the
   * audit entries that reference it. So `getActiveGrant` keeps returning a revoked
   * grant's id, and the contract exposes no getter for the flag itself. Tracking
   * PermissionRevoked events is how the UI learns a grant is dead without a redeploy.
   */
  const [revokedGrants, setRevokedGrants] = useState<Set<string>>(new Set());
  const markRevoked = (id: Hex) => setRevokedGrants((prev) => new Set(prev).add(id.toLowerCase()));

  useEffect(() => {
    if (!publicClient || !projectId) return;
    let cancelled = false;
    (async () => {
      const latest = await publicClient.getBlockNumber();
      const logs = await publicClient.getContractEvents({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        eventName: 'PermissionRevoked',
        args: { project_id: projectId },
        fromBlock: latest > 90_000n ? latest - 90_000n : 0n,
      });
      if (cancelled) return;
      setRevokedGrants(new Set(logs.map((l) => (l.args.grant_id as Hex).toLowerCase())));
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [publicClient, projectId]);

  useWatchContractEvent({
    address: REGISTRY,
    abi: REGISTRY_ABI,
    eventName: 'PermissionRevoked',
    args: { project_id: projectId ?? undefined },
    enabled: !!projectId,
    onLogs: (logs) => logs.forEach((l) => markRevoked(l.args.grant_id as Hex)),
  });

  const isRevoked = !!activeGrant && revokedGrants.has(activeGrant.toLowerCase());

  const { writeContractAsync, data: txHash, isPending: signing, reset: resetWrite } = useWriteContract();
  const { isLoading: mining } = useWaitForTransactionReceipt({ hash: txHash });
  // Guard on txHash explicitly: a wallet prompt that is dismissed rather than
  // rejected leaves the mutation pending forever, which would disable the button
  // for the rest of the session with no way to tell why.
  const busy = signing || (!!txHash && mining);

  /**
   * Why the grant button is unavailable, in the user's terms. A greyed-out control
   * with no explanation is unusable — during a demo it is indistinguishable from a
   * broken app.
   */
  const blocked = busy
    ? null
    : !projectId
      ? 'Waiting for the gatekeeper. Is it running on :8787?'
      : !isConnected
      ? 'Connect a wallet to grant access.'
      : owner === undefined
        ? 'Reading the project owner from the contract…'
        : !isOwner
          ? `Only the project owner can grant. Connect ${short(owner as string)}.`
          : files.length === 0
            ? 'Unlock the file list first.'
            : selected.size === 0
              ? 'Tick at least one file.'
              : !agentValid
                ? 'Enter a valid agent wallet address.'
                : null;

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  // Expiry lives in the grant event rather than a getter, so read it from the log.
  useEffect(() => {
    if (!publicClient || !activeGrant) return setExpiresAt(null);
    (async () => {
      const latest = await publicClient.getBlockNumber();
      const logs = await publicClient.getContractEvents({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        eventName: 'PermissionGranted',
        args: { grant_id: activeGrant },
        fromBlock: latest > 90_000n ? latest - 90_000n : 0n,
      });
      setExpiresAt(logs.length ? Number(logs[logs.length - 1].args.expires_at) : null);
    })().catch(() => setExpiresAt(null));
  }, [publicClient, activeGrant]);

  const remaining = expiresAt ? expiresAt - now : null;
  const live = activeGrant && !isRevoked && remaining !== null && remaining > 0;

  async function unlock() {
    setError(null);
    setUnlocking(true);
    try {
      const data = await fetchProject(projectId!, address!, (message) => signMessageAsync({ message }));
      setFiles(data.files);
      setProjectName(data.projectName);
      setToken(data.token);
      setSelected(new Set(data.files.filter((f) => f.path.startsWith('src/auth')).map((f) => f.path)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUnlocking(false);
    }
  }

  /**
   * Approve one agent's request for one file.
   *
   * The trap here is D2 again: `grantPermission` REPLACES the agent's grant. Sending
   * only the requested file would revoke everything else it holds — the agent would be
   * handed the file it asked for and lose the ones it was already working with. So the
   * agent's live scope is read back from the gatekeeper and the new file is added to it.
   */
  async function approve(request: AccessRequest) {
    if (!projectId || !token) return;
    setError(null);
    setApproving(request.id);
    try {
      const { files: current } = await fetchScope(projectId, request.agent, token);
      const keep = new Set(current);
      const ids = files.filter((f) => keep.has(f.path)).map((f) => f.fileId);
      if (!ids.includes(request.fileId)) ids.push(request.fileId);

      await writeContractAsync({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        functionName: 'grantPermission',
        args: [projectId, request.agent, ids, BigInt(Math.floor(Date.now() / 1000) + minutes * 60)],
        ...(await fees()),
      });
      // No callback to the gatekeeper: it is polling the contract, and the grant landing
      // on-chain is what releases the agent. The chain stays the only authority.
      await refetchGrant();
    } catch (e) {
      setError((e as Error).message.split('\n')[0]);
      setApproving(null);
    }
  }

  // Clearing the file list too, so the Unlock button comes back — otherwise the console
  // sits there looking fine while quietly no longer able to answer anything.
  const onSessionExpired = () => {
    setToken(null);
    setFiles([]);
    setError('Gatekeeper session expired. Unlock the file list again to keep answering access requests.');
  };

  /**
   * Fee overrides read from the chain, with headroom.
   *
   * Wallets estimate Arbitrum's base fee poorly and cache the result, which produces
   * "max fee per gas less than block base fee" — the transaction is signed but can
   * never be included. Quoting the live base fee with a 3x ceiling avoids depending
   * on the wallet's guess. Arbitrum fees are tiny, so the headroom costs nothing:
   * the ceiling is a maximum, not an amount spent.
   */
  async function fees() {
    if (!publicClient) return {};
    try {
      const { maxFeePerGas, maxPriorityFeePerGas } = await publicClient.estimateFeesPerGas();
      return maxFeePerGas
        ? { maxFeePerGas: maxFeePerGas * 3n, maxPriorityFeePerGas: maxPriorityFeePerGas ?? 0n }
        : {};
    } catch {
      return {};
    }
  }

  async function grant() {
    setError(null);
    try {
      // D2: a grant REPLACES the previous one, so the complete current selection is
      // always sent. Sending only newly-ticked files would silently revoke the rest.
      const ids = files.filter((f) => selected.has(f.path)).map((f) => f.fileId);
      await writeContractAsync({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        functionName: 'grantPermission',
        args: [projectId!, agent as Address, ids, BigInt(Math.floor(Date.now() / 1000) + minutes * 60)],
        ...(await fees()),
      });
      await refetchGrant();
    } catch (e) {
      setError((e as Error).message.split('\n')[0]);
    }
  }

  async function revoke() {
    setError(null);
    try {
      await writeContractAsync({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        functionName: 'revokePermission',
        args: [activeGrant!],
        ...(await fees()),
      });
      // Reflect it immediately rather than waiting for the event to be indexed —
      // on stage, a revoke that appears to do nothing for several seconds reads as
      // a broken product.
      markRevoked(activeGrant!);
      await refetchGrant();
    } catch (e) {
      setError((e as Error).message.split('\n')[0]);
    }
  }

  const grouped = useMemo(() => {
    const byDir = new Map<string, ProjectFile[]>();
    for (const f of files) {
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '/';
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir)!.push(f);
    }
    return [...byDir.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [files]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-[1180px] flex-col px-6 py-7">
      <header className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b-2 border-ink pb-4">
        <div>
          <h1 className="font-mono text-[26px] leading-none font-700 tracking-[-0.02em]">PromptShield</h1>
          <p className="mt-2 max-w-xl text-[14px] text-slate">
            Give an AI agent specific files for a set time. Everything else stays encrypted, and every attempt is
            recorded on-chain.
          </p>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px]">
          <a
            href={explorer(`address/${REGISTRY}`)}
            target="_blank"
            rel="noreferrer"
            className="text-slate underline-offset-2 hover:text-accent hover:underline"
          >
            contract {short(REGISTRY)}
          </a>
          {isConnected ? (
            <button
              onClick={() => disconnect()}
              className="border border-ink px-3 py-1.5 transition-colors hover:bg-ink hover:text-white"
            >
              {short(address)}
            </button>
          ) : (
            <button
              onClick={() => connect({ connector: connectors[0] })}
              disabled={connecting}
              className="bg-ink px-3 py-1.5 text-white transition-opacity hover:opacity-85 disabled:opacity-50"
            >
              {connecting ? 'Connecting…' : 'Connect wallet'}
            </button>
          )}
        </div>
      </header>

      {error && (
        <p className="mb-5 border-l-2 border-deny bg-surface px-4 py-3 font-mono text-[13px] text-deny">{error}</p>
      )}

      <div className="grid min-h-0 flex-1 gap-9 lg:grid-cols-[380px_1fr]">
        {/* ---- controls ---- */}
        <div className="flex flex-col gap-7">
          {/* First in the column on purpose: a blocked agent is the only thing here that
              is waiting on a human, so it must be the first thing the eye lands on. */}
          <Requests
            projectId={projectId}
            token={token}
            minutes={minutes}
            busyId={approving}
            onApprove={approve}
            onSessionExpired={onSessionExpired}
          />

          <section>
            <h2 className="mb-3 border-b border-hairline pb-2 font-mono text-[13px] font-600 tracking-[0.18em] uppercase">
              Project
            </h2>

            {!isConnected ? (
              <p className="text-[14px] text-slate">Connect the owner wallet to manage access.</p>
            ) : files.length === 0 ? (
              <div>
                <p className="mb-3 text-[14px] text-slate">
                  The file list is encrypted. Sign a message to prove you own this project and load it.
                </p>
                <button
                  onClick={unlock}
                  disabled={unlocking}
                  className="w-full bg-ink py-2.5 font-mono text-[12px] tracking-[0.1em] text-white uppercase transition-opacity hover:opacity-85 disabled:opacity-50"
                >
                  {unlocking ? 'Waiting for signature…' : 'Unlock file list'}
                </button>
                {!isOwner && owner && (
                  <p className="mt-3 font-mono text-[12px] text-deny">
                    This wallet is not the owner. Owner is {short(owner as string)}.
                  </p>
                )}
              </div>
            ) : (
              <>
                <p className="mb-3 font-mono text-[12px] text-slate">
                  {projectName} · {files.length} files encrypted
                </p>
                <div className="border border-hairline bg-surface">
                  {grouped.map(([dir, group]) => (
                    <div key={dir} className="border-b border-hairline last:border-b-0">
                      <div className="bg-paper/60 px-3 py-1.5 font-mono text-[11px] tracking-[0.08em] text-slate">
                        {dir}
                      </div>
                      {group.map((f) => {
                        const name = f.path.slice(f.path.lastIndexOf('/') + 1);
                        const on = selected.has(f.path);
                        return (
                          <label
                            key={f.path}
                            className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 font-mono text-[13px] hover:bg-paper/50"
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={(e) => {
                                const next = new Set(selected);
                                e.target.checked ? next.add(f.path) : next.delete(f.path);
                                setSelected(next);
                              }}
                            />
                            <span className={on ? '' : 'text-slate'}>{name}</span>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="mt-4 space-y-3">
                  <label className="block">
                    <span className="font-mono text-[11px] tracking-[0.1em] text-slate uppercase">Agent wallet</span>
                    <input
                      value={agent}
                      onChange={(e) => setAgent(e.target.value.trim())}
                      spellCheck={false}
                      className="mt-1 w-full border border-hairline bg-surface px-2.5 py-2 font-mono text-[12px] outline-none focus:border-accent"
                    />
                  </label>

                  <label className="block">
                    <span className="font-mono text-[11px] tracking-[0.1em] text-slate uppercase">Expires in</span>
                    <div className="mt-1 flex gap-1.5">
                      {[5, 10, 30, 60].map((m) => (
                        <button
                          key={m}
                          onClick={() => setMinutes(m)}
                          className={`flex-1 border py-1.5 font-mono text-[12px] transition-colors ${
                            minutes === m ? 'border-ink bg-ink text-white' : 'border-hairline hover:border-ink'
                          }`}
                        >
                          {m}m
                        </button>
                      ))}
                    </div>
                  </label>

                  <button
                    onClick={grant}
                    disabled={busy || blocked !== null}
                    className="w-full bg-accent py-2.5 font-mono text-[12px] tracking-[0.1em] text-white uppercase transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    {busy ? 'Confirming…' : `Grant ${selected.size} file${selected.size === 1 ? '' : 's'}`}
                  </button>

                  {blocked ? (
                    <p className="font-mono text-[11px] leading-relaxed text-deny">{blocked}</p>
                  ) : (
                    <p className="font-mono text-[11px] leading-relaxed text-slate">
                      Granting replaces the agent&rsquo;s previous access with exactly what is ticked above.
                    </p>
                  )}

                  {busy && (
                    <button
                      onClick={() => resetWrite()}
                      className="w-full font-mono text-[11px] text-slate underline-offset-2 hover:text-accent hover:underline"
                    >
                      Stuck on &ldquo;Confirming&rdquo;? Reset the pending transaction.
                    </button>
                  )}
                </div>
              </>
            )}
          </section>

          {/* ---- active grant ---- */}
          <section>
            <h2 className="mb-3 border-b border-hairline pb-2 font-mono text-[13px] font-600 tracking-[0.18em] uppercase">
              Active grant
            </h2>
            {!live ? (
              <p className="font-mono text-[13px] text-slate">
                {!activeGrant
                  ? 'None. Every request is denied.'
                  : isRevoked
                    ? 'Revoked. The agent is denied on its next read.'
                    : 'Expired. The agent is denied on its next read.'}
              </p>
            ) : (
              <div className="border border-ink bg-surface p-4">
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-[12px] text-slate">{short(activeGrant!, 10, 6)}</span>
                  <span className="font-mono text-[22px] font-600 tabular-nums">
                    {String(Math.floor(remaining! / 60)).padStart(2, '0')}:
                    {String(remaining! % 60).padStart(2, '0')}
                  </span>
                </div>
                <button
                  onClick={revoke}
                  disabled={busy}
                  className="mt-4 w-full border-2 border-deny py-2.5 font-mono text-[12px] tracking-[0.1em] text-deny uppercase transition-colors hover:bg-deny hover:text-white disabled:opacity-40"
                >
                  {busy ? 'Confirming…' : 'Revoke now'}
                </button>
              </div>
            )}
          </section>
        </div>

        {/* ---- the ledger ---- */}
        <Ledger files={files} projectId={projectId} />
      </div>
    </main>
  );
}
