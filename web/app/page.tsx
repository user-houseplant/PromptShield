'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useAccount,
  useConnect,
  useDisconnect,
  useReadContract,
  useSignMessage,
  useWriteContract,
  usePublicClient,
  useSwitchChain,
} from 'wagmi';
import { arbitrumSepolia } from 'wagmi/chains';
import { useWaitForTransactionReceipt } from 'wagmi';
import type { Address, GetContractEventsReturnType, Hex } from 'viem';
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
import { useEventTail } from '@/lib/useEventTail';
import { Ledger } from './Ledger';
import { Requests } from './Requests';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowRightCircle, Zap, LockKeyhole, Fingerprint, Menu, X, BookOpen, HelpCircle, Shield, FileText, Activity } from 'lucide-react';

const short = (v?: string, head = 6, tail = 4) => (v ? `${v.slice(0, head)}…${v.slice(-tail)}` : '');

type RevokedLogs = GetContractEventsReturnType<typeof REGISTRY_ABI, 'PermissionRevoked'>;

export default function Home() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const { address, isConnected, chainId } = useAccount();
  const { connectAsync, connectors, isPending: connecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();
  const { switchChainAsync } = useSwitchChain();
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
  /** Seconds spent waiting on a sleeping gatekeeper, or null once it answers. */
  const [wakingFor, setWakingFor] = useState<number | null>(null);
  /** Brief confirmation shown after a wait, so the visitor knows they can start. */
  const [readyFlash, setReadyFlash] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [registryAddress, setRegistryAddress] = useState<Address>(REGISTRY);

  async function handleConnect() {
    setError(null);
    if (!connectors.length || !connectors[0]) {
      setError('No Web3 wallet extension detected. Please install MetaMask in your browser.');
      return;
    }
    try {
      await connectAsync({ connector: connectors[0] });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    /**
     * The gatekeeper sleeps on Render's free tier and takes ~50s to wake. A single
     * failed call would put a red error on screen for a visitor whose only mistake
     * was arriving first, so keep retrying and say what is happening instead.
     */
    let cancelled = false;
    const startedAt = Date.now();
    const GIVE_UP_MS = 120_000;

    // The clock starts before the first call, not after it fails. A sleeping Render
    // instance holds the connection open while it boots rather than refusing it, so
    // the common case is one slow fetch — not an error to retry. Waiting for a
    // rejection before showing anything would leave the screen silent for ~50s,
    // which is the exact problem this is here to solve.
    setWakingFor(0);
    const tick = setInterval(() => {
      if (!cancelled) setWakingFor(Math.round((Date.now() - startedAt) / 1000));
    }, 1000);

    const settle = () => {
      clearInterval(tick);
      setWakingFor(null);
    };

    const attempt = async () => {
      try {
        const cfg = await fetchConfig();
        if (cancelled) return;
        setProjectId(cfg.projectId);
        setAgent((a) => a || cfg.demoAgent || '');
        if (cfg.registry) setRegistryAddress(cfg.registry);
        settle();
        setError(null);
        // Tell the visitor the wait is over, but only if there was one worth naming.
        if (Date.now() - startedAt > 3000) {
          setReadyFlash(true);
          setTimeout(() => setReadyFlash(false), 6000);
        }
      } catch (e) {
        if (cancelled) return;
        // Reached only if the connection is refused outright — a boot that overran
        // Render's proxy, or a genuinely down service. Retry until we give up.
        if (Date.now() - startedAt < GIVE_UP_MS) {
          setTimeout(attempt, 3000);
        } else {
          settle();
          setError((e as Error).message);
        }
      }
    };
    attempt();
    return () => {
      cancelled = true;
      clearInterval(tick);
    };
  }, []);

  const { data: owner } = useReadContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: 'getProjectOwner',
    args: [projectId!],
    query: { enabled: !!projectId && !!registryAddress },
  });

  const agentValid = /^0x[a-fA-F0-9]{40}$/.test(agent);
  const { data: grantId, refetch: refetchGrant } = useReadContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: 'getActiveGrant',
    args: [projectId!, agent as Address],
    query: { enabled: agentValid && !!projectId && !!registryAddress, refetchInterval: 4000 },
  });

  const activeGrant = grantId && grantId !== ZERO32 ? (grantId as Hex) : null;
  const isOwner = !!owner && !!address && (owner as string).toLowerCase() === address.toLowerCase();

  const [revokedGrants, setRevokedGrants] = useState<Set<string>>(new Set());
  const markRevoked = (id: Hex) => setRevokedGrants((prev) => new Set(prev).add(id.toLowerCase()));

  // Backfill and live tail in one: revocations only ever get added to the set, so a
  // repeated or empty read is a no-op rather than something that could un-revoke a grant.
  const onRevoked = useCallback((logs: RevokedLogs) => {
    if (!logs.length) return;
    setRevokedGrants((prev) => {
      const next = new Set(prev);
      logs.forEach((l) => next.add((l.args.grant_id as Hex).toLowerCase()));
      return next;
    });
  }, []);

  useEventTail({
    address: registryAddress,
    abi: REGISTRY_ABI,
    eventName: 'PermissionRevoked',
    args: projectId ? { project_id: projectId } : undefined,
    enabled: !!projectId,
    onLogs: onRevoked,
  });

  const isRevoked = !!activeGrant && revokedGrants.has(activeGrant.toLowerCase());
  const { writeContractAsync, data: txHash, isPending: signing, reset: resetWrite } = useWriteContract();
  const { isLoading: mining } = useWaitForTransactionReceipt({ hash: txHash });
  const busy = signing || (!!txHash && mining);

  const blocked = busy
    ? null
    : !projectId
      ? 'Waiting for Gatekeeper backend. Is it running on :8787?'
      : !isConnected
      ? 'Connect a wallet to manage permissions.'
      : owner === undefined
        ? 'Reading project owner from smart contract…'
        : !isOwner
          ? `Only project owner can grant. Connect ${short(owner as string)}.`
          : files.length === 0
            ? 'Unlock the file list first.'
            : selected.size === 0
              ? 'Select at least one file to grant.'
              : !agentValid
                ? 'Enter a valid agent wallet address.'
                : null;

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!publicClient || !activeGrant || !registryAddress) return setExpiresAt(null);
    (async () => {
      const latest = await publicClient.getBlockNumber();
      const logs = await publicClient.getContractEvents({
        address: registryAddress,
        abi: REGISTRY_ABI,
        eventName: 'PermissionGranted',
        args: { grant_id: activeGrant },
        fromBlock: latest > 90_000n ? latest - 90_000n : 0n,
      });
      setExpiresAt(logs.length ? Number(logs[logs.length - 1].args.expires_at) : null);
    })().catch(() => setExpiresAt(null));
  }, [publicClient, activeGrant, registryAddress]);

  const remaining = expiresAt ? expiresAt - now : null;
  const live = activeGrant && !isRevoked && remaining !== null && remaining > 0;
  const initialDuration = minutes * 60;
  const progressPercent = live && remaining ? Math.min(100, Math.max(0, (remaining / initialDuration) * 100)) : 0;

  async function unlock() {
    setError(null);
    setUnlocking(true);
    try {
      let activeAddr = address;
      if (!activeAddr || !isConnected) {
        if (!connectors.length || !connectors[0]) {
          throw new Error('No Web3 wallet extension detected. Please install MetaMask in your browser.');
        }
        const conn = await connectAsync({ connector: connectors[0] });
        activeAddr = conn.accounts[0];
      }
      if (!projectId) {
        throw new Error('Gatekeeper backend is not ready. Make sure `npm run serve` is running in gatekeeper/.');
      }
      const data = await fetchProject(projectId, activeAddr, (message) => signMessageAsync({ message }));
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
      if (chainId !== arbitrumSepolia.id && switchChainAsync) {
        await switchChainAsync({ chainId: arbitrumSepolia.id });
      }
      const { files: current } = await fetchScope(projectId, request.agent, token);
      const keep = new Set(current);
      const ids = files.filter((f) => keep.has(f.path)).map((f) => f.fileId);
      if (!ids.includes(request.fileId)) ids.push(request.fileId);

      await writeContractAsync({
        address: registryAddress,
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
      if (chainId !== arbitrumSepolia.id && switchChainAsync) {
        await switchChainAsync({ chainId: arbitrumSepolia.id });
      }
      const ids = files.filter((f) => selected.has(f.path)).map((f) => f.fileId);
      await writeContractAsync({
        address: registryAddress,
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
      if (chainId !== arbitrumSepolia.id && switchChainAsync) {
        await switchChainAsync({ chainId: arbitrumSepolia.id });
      }
      await writeContractAsync({
        address: registryAddress,
        abi: REGISTRY_ABI,
        functionName: 'revokePermission',
        args: [activeGrant!],
        ...(await fees()),
      });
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

  const selectAll = () => setSelected(new Set(files.map((f) => f.path)));
  const deselectAll = () => setSelected(new Set());

  const navLinks = [
    { label: 'Features', href: '#manifest' },
    { label: 'Security', onClick: () => setDocsOpen(true) },
    { label: 'Help', onClick: () => setHelpOpen(true) },
  ];

  const fadeUp = {
    hidden: { opacity: 0, y: 28 },
    visible: (i: number) => ({
      opacity: 1,
      y: 0,
      // `as const` keeps this a 4-tuple. Widened to number[] it stops matching
      // framer-motion's cubic-bezier Easing type and the production build fails.
      transition: { delay: i * 0.15, duration: 0.6, ease: [0.22, 1, 0.36, 1] as const },
    }),
  };

  return (
    <div className="relative w-full min-h-screen font-body text-[#192837] overflow-x-hidden bg-[#F2F2EE]">
      {/* Fullscreen Hero Section Container with Visible Background Video */}
      <section className="relative w-full h-screen overflow-hidden flex flex-col justify-between">
        {/* Background Video (Layer 0) */}
        <video
          autoPlay
          muted
          loop
          playsInline
          className="absolute inset-0 z-0 object-cover w-full h-full pointer-events-none opacity-80"
        >
          <source
            src="https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260518_003132_8b7edcb6-c64d-4a52-a9ca-879942e122ad.mp4"
            type="video/mp4"
          />
        </video>

        {/* Gradient Overlay for Text Readability & Smooth Transition */}
        <div className="absolute inset-0 z-1 bg-gradient-to-b from-[#F2F2EE]/40 via-transparent to-[#F2F2EE] pointer-events-none" />

        {/* Top Navbar */}
        <header className="relative z-10 w-full max-w-[1280px] mx-auto px-5 sm:px-8 py-4 sm:py-5 flex items-center justify-between">
          <a href="#" className="flex items-center gap-3">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" fill="none" overflow="visible" viewBox="0 0 256 256">
              <path
                d="M 64 128 L 64.5 128 L 32 95 L 0 64 L 0 0 L 64 0 L 128 64 L 128 64.5 L 161 32 L 192 0 L 256 0 L 256 64 L 192 128 L 128 128 L 128 192 L 96 223 L 63.5 256 L 0 256 L 0 192 Z M 256 192 L 224 223 L 191.5 256 L 128 256 L 128 192 L 192 128 L 256 128 Z"
                fill="#192837"
              />
            </svg>
            <span className="font-heading text-2xl font-bold tracking-tight text-[#192837]">PromptShield</span>
          </a>

          {/* Desktop Links */}
          <nav className="hidden md:flex items-center gap-8">
            {navLinks.map((item) => (
              item.onClick ? (
                <button
                  key={item.label}
                  onClick={item.onClick}
                  className="text-sm font-medium text-[#192837] opacity-80 hover:opacity-100 transition-opacity cursor-pointer"
                >
                  {item.label}
                </button>
              ) : (
                <a
                  key={item.label}
                  href={item.href}
                  className="text-sm font-medium text-[#192837] opacity-80 hover:opacity-100 transition-opacity"
                >
                  {item.label}
                </a>
              )
            ))}
          </nav>

          {/* Desktop Action Buttons */}
          <div className="hidden md:flex items-center gap-3">
            <div className="flex items-center gap-2 rounded-full bg-[#192837]/5 backdrop-blur-md border border-[#192837]/10 px-3.5 py-1.5 font-mono text-[12px] font-semibold text-[#192837]">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse"></span>
              Arbitrum Sepolia
            </div>

            {isConnected ? (
              <button
                onClick={() => disconnect()}
                className="btn-accent px-5 py-2.5 text-sm font-semibold"
              >
                {short(address)}
              </button>
            ) : (
              <button
                onClick={handleConnect}
                disabled={connecting}
                className="btn-accent px-5 py-2.5 text-sm font-semibold"
              >
                {connecting ? 'Connecting…' : 'Connect Wallet'}
              </button>
            )}
          </div>

          {/* Mobile Hamburger Toggle */}
          <button
            onClick={() => setMobileMenuOpen(true)}
            className="md:hidden p-2 text-[#192837] hover:opacity-80 transition-opacity"
            aria-label="Open Menu"
          >
            <Menu size={28} />
          </button>
        </header>

        {/* Hero Content Block */}
        <main className="relative z-10 w-full max-w-[1280px] mx-auto px-5 sm:px-8 flex-1 flex flex-col justify-center" style={{ paddingTop: 'clamp(32px, 6vw, 64px)' }}>
          <div className="max-w-[680px]">
            {/* Hero Heading */}
            <motion.h1
              custom={0}
              initial="hidden"
              animate="visible"
              variants={fadeUp}
              className="font-heading text-[#192837] font-bold leading-[1.2] tracking-[-0.01em] mb-6"
              style={{ fontSize: 'clamp(1.65rem, 5vw, 3.15rem)' }}
            >
              <span className="whitespace-nowrap inline-flex items-center gap-2">
                <span>Lock Down Your AI Agents</span>
                <span className="inline-flex items-center justify-center p-1.5 sm:p-2 rounded-xl bg-[#7342E2]/12 text-[#7342E2] align-middle shadow-xs">
                  <LockKeyhole size={24} />
                </span>
              </span>
              <br />
              <span className="whitespace-nowrap inline-flex items-center gap-2">
                <span>with Ironclad Security</span>
                <span className="inline-flex items-center justify-center p-1.5 sm:p-2 rounded-xl bg-[#7342E2]/12 text-[#7342E2] align-middle shadow-xs">
                  <Fingerprint size={24} />
                </span>
              </span>
            </motion.h1>

            {/* PromptShield Accurate Hero Subtext */}
            <motion.p
              custom={1}
              initial="hidden"
              animate="visible"
              variants={fadeUp}
              className="font-body text-[#192837] opacity-85 leading-[1.65] max-w-[560px] mb-8 font-medium"
              style={{ fontSize: 'clamp(0.9rem, 2.5vw, 1.1rem)' }}
            >
              Give AI agents time-bound, file-level access to your repositories. Everything else stays encrypted with AES-256, and every access attempt is recorded immutably on Arbitrum.
            </motion.p>

            {/* Hero CTA Button */}
            <motion.div custom={2} initial="hidden" animate="visible" variants={fadeUp}>
              <button
                onClick={() => {
                  const el = document.getElementById('console');
                  if (el) el.scrollIntoView({ behavior: 'smooth' });
                  if (!isConnected) handleConnect();
                }}
                className="btn-accent cursor-pointer inline-flex items-center justify-between min-w-[210px] px-6 py-4 rounded-[50px] font-semibold text-white shadow-lg shadow-[#7342E2]/28 hover:scale-[1.04] hover:brightness-[1.1] active:scale-[0.96] transition-all gap-8"
                style={{ fontSize: 'clamp(0.9rem, 2vw, 1rem)' }}
              >
                <span>Launch Console</span>
                <ArrowRightCircle size={20} />
              </button>
            </motion.div>
          </div>
        </main>
      </section>

      {/* Mobile Drawer Sheet */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setMobileMenuOpen(false)}
              className="fixed inset-0 z-40 bg-[#192837]/35 backdrop-blur-sm"
            />
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              className="fixed right-0 top-0 z-50 h-[100dvh] w-[min(88vw,360px)] bg-[#CFC8C5] shadow-[-12px_0_48px_rgba(25,40,55,0.18)] p-6 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between pb-4 border-b border-[#192837]/15">
                  <div className="flex items-center gap-2.5">
                    <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" fill="none" viewBox="0 0 256 256">
                      <path
                        d="M 64 128 L 64.5 128 L 32 95 L 0 64 L 0 0 L 64 0 L 128 64 L 128 64.5 L 161 32 L 192 0 L 256 0 L 256 64 L 192 128 L 128 128 L 128 192 L 96 223 L 63.5 256 L 0 256 L 0 192 Z M 256 192 L 224 223 L 191.5 256 L 128 256 L 128 192 L 192 128 L 256 128 Z"
                        fill="#192837"
                      />
                    </svg>
                    <span className="font-heading text-xl font-bold text-[#192837]">PromptShield</span>
                  </div>
                  <button onClick={() => setMobileMenuOpen(false)} className="p-1 text-[#192837]">
                    <X size={24} />
                  </button>
                </div>

                <div className="mt-6 flex flex-col gap-4">
                  {navLinks.map((item, i) => (
                    item.onClick ? (
                      <button
                        key={item.label}
                        onClick={() => {
                          setMobileMenuOpen(false);
                          item.onClick!();
                        }}
                        className="text-left text-lg font-medium text-[#192837] hover:opacity-70 transition-opacity"
                      >
                        {item.label}
                      </button>
                    ) : (
                      <a
                        key={item.label}
                        href={item.href}
                        onClick={() => setMobileMenuOpen(false)}
                        className="text-lg font-medium text-[#192837] hover:opacity-70 transition-opacity"
                      >
                        {item.label}
                      </a>
                    )
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-3 pt-6 border-t border-[#192837]/15">
                {isConnected ? (
                  <button
                    onClick={() => {
                      disconnect();
                      setMobileMenuOpen(false);
                    }}
                    className="btn-accent w-full py-3 text-sm font-semibold text-center"
                  >
                    {short(address)}
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      handleConnect();
                      setMobileMenuOpen(false);
                    }}
                    className="btn-accent w-full py-3 text-sm font-semibold text-center"
                  >
                    {connecting ? 'Connecting…' : 'Connect Wallet'}
                  </button>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Docs Drawer / Modal */}
      <AnimatePresence>
        {docsOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDocsOpen(false)}
              className="absolute inset-0 bg-[#192837]/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 w-full max-w-[640px] max-h-[85vh] overflow-y-auto rounded-3xl bg-white p-6 sm:p-8 shadow-2xl border border-[#192837]/10"
            >
              <div className="flex items-center justify-between pb-4 border-b border-[#192837]/10">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#7342E2] text-white">
                    <BookOpen size={20} />
                  </div>
                  <div>
                    <h3 className="font-heading text-xl font-bold text-[#192837]">Protocol Specifications</h3>
                    <p className="text-xs font-mono text-[#192837]/60">PromptShield Architecture & Smart Contract</p>
                  </div>
                </div>
                <button onClick={() => setDocsOpen(false)} className="p-1 text-[#192837]/60 hover:text-[#192837]">
                  <X size={22} />
                </button>
              </div>

              <div className="mt-6 space-y-5 text-sm text-[#192837]/80 leading-relaxed">
                <div className="rounded-2xl bg-[#F2F2EE] p-4 space-y-2 border border-[#192837]/10">
                  <h4 className="font-heading text-base font-bold text-[#192837] flex items-center gap-2">
                    <Shield className="text-[#7342E2]" size={18} /> 1. AES-256 Client & Gatekeeper Encryption
                  </h4>
                  <p>
                    All project repository files are encrypted locally before storage using AES-256-GCM. The Gatekeeper proxy server (running on <code>:8787</code>) verifies wallet signatures before streaming decrypted chunks to authorized AI agents.
                  </p>
                </div>

                <div className="rounded-2xl bg-[#F2F2EE] p-4 space-y-2 border border-[#192837]/10">
                  <h4 className="font-heading text-base font-bold text-[#192837] flex items-center gap-2">
                    <Activity className="text-[#7342E2]" size={18} /> 2. Arbitrum Sepolia On-Chain Enforcement
                  </h4>
                  <p>
                    Permissions are registered on the <strong>PolicyRegistry</strong> smart contract:
                  </p>
                  <code className="block rounded-xl bg-white p-2.5 font-mono text-[11px] font-bold text-[#192837] border border-[#192837]/10 break-all">
                    {registryAddress}
                  </code>
                </div>

                <div className="rounded-2xl bg-[#F2F2EE] p-4 space-y-2 border border-[#192837]/10">
                  <h4 className="font-heading text-base font-bold text-[#192837] flex items-center gap-2">
                    <FileText className="text-[#7342E2]" size={18} /> 3. Ephemeral Time-To-Live (TTL) Grants
                  </h4>
                  <p>
                    Grants auto-expire after the chosen duration (5m, 10m, 30m, 60m). Repository owners can also execute immediate revocation transactions at any time.
                  </p>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-[#192837]/10 text-right">
                <button onClick={() => setDocsOpen(false)} className="btn-accent px-6 py-2.5 text-sm font-semibold">
                  Close Docs
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Help & Troubleshooting Drawer / Modal */}
      <AnimatePresence>
        {helpOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setHelpOpen(false)}
              className="absolute inset-0 bg-[#192837]/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 w-full max-w-[640px] max-h-[85vh] overflow-y-auto rounded-3xl bg-white p-6 sm:p-8 shadow-2xl border border-[#192837]/10"
            >
              <div className="flex items-center justify-between pb-4 border-b border-[#192837]/10">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#7342E2] text-white">
                    <HelpCircle size={20} />
                  </div>
                  <div>
                    <h3 className="font-heading text-xl font-bold text-[#192837]">Help & Setup Guide</h3>
                    <p className="text-xs font-mono text-[#192837]/60">Getting Started with PromptShield</p>
                  </div>
                </div>
                <button onClick={() => setHelpOpen(false)} className="p-1 text-[#192837]/60 hover:text-[#192837]">
                  <X size={22} />
                </button>
              </div>

              <div className="mt-6 space-y-4 text-sm text-[#192837]/80">
                <div className="flex gap-3 items-start">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7342E2] font-mono text-xs font-bold text-white">1</span>
                  <div>
                    <h4 className="font-heading font-bold text-[#192837]">Connect Web3 Wallet</h4>
                    <p className="text-xs text-[#192837]/70 mt-0.5">Click <strong>Connect Wallet</strong> in the top header and select MetaMask on Arbitrum Sepolia.</p>
                  </div>
                </div>

                <div className="flex gap-3 items-start">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7342E2] font-mono text-xs font-bold text-white">2</span>
                  <div>
                    <h4 className="font-heading font-bold text-[#192837]">Unlock Encrypted Manifest</h4>
                    <p className="text-xs text-[#192837]/70 mt-0.5">Click <strong>Unlock File List</strong> in Step 1 to issue a signature verifying repository ownership.</p>
                  </div>
                </div>

                <div className="flex gap-3 items-start">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7342E2] font-mono text-xs font-bold text-white">3</span>
                  <div>
                    <h4 className="font-heading font-bold text-[#192837]">Issue Time-Bound Access</h4>
                    <p className="text-xs text-[#192837]/70 mt-0.5">Enter your target AI Agent wallet, pick a duration (e.g. 10m), select files, and click <strong>Grant Access</strong>.</p>
                  </div>
                </div>

                <div className="flex gap-3 items-start">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#7342E2] font-mono text-xs font-bold text-white">4</span>
                  <div>
                    <h4 className="font-heading font-bold text-[#192837]">Verify On-Chain Audit Logs</h4>
                    <p className="text-xs text-[#192837]/70 mt-0.5">Watch the <strong>On-Chain Access Ledger</strong> live stream every ALLOW / DENY decision with Arbiscan links.</p>
                  </div>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-[#192837]/10 text-right">
                <button onClick={() => setHelpOpen(false)} className="btn-accent px-6 py-2.5 text-sm font-semibold">
                  Got It
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Interactive Application Console Section (#console) */}
      <section id="console" className="relative z-10 w-full max-w-[1280px] mx-auto px-5 sm:px-8 py-16 border-t border-[#192837]/10">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-[#7342E2]">
              Security Protocol
            </span>
            <h2 className="font-heading text-3xl font-bold text-[#192837]">
              PromptShield Access Console
            </h2>
          </div>
          <p className="text-xs text-[#192837]/60 font-mono">
            Enforced on Arbitrum Sepolia (Chain ID 421614)
          </p>
        </div>

        {/* Waking banner. Deliberately not styled as an error: nothing is wrong,
            the free-tier service is just cold and the wait is finite. */}
        {wakingFor !== null && (
          <div className="mb-6 flex items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 font-mono text-[12px] font-semibold text-amber-900 shadow-sm">
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-amber-700 border-t-transparent" />
            <span>
              {/* Elapsed, never a countdown: the wake time is not knowable up front,
                  and a countdown that overruns reads as broken. */}
              Starting the gatekeeper — free hosting sleeps when idle.{' '}
              <strong>{wakingFor}s</strong> elapsed, usually ready within 50s.
            </span>
          </div>
        )}

        {readyFlash && (
          <div className="mb-6 flex items-center gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 font-mono text-[12px] font-semibold text-emerald-900 shadow-sm">
            <span>✅ Gatekeeper is live — connect your wallet and unlock the file list.</span>
          </div>
        )}

        {/* Alert Banner */}
        {error && (
          <div className="mb-6 flex items-center justify-between rounded-2xl border border-rose-300 bg-rose-50 p-4 font-mono text-[12px] font-semibold text-rose-800 shadow-sm">
            <span>⚠️ {error}</span>
            <button onClick={() => setError(null)} className="font-bold text-rose-900 hover:text-black">✕</button>
          </div>
        )}

        {/* Pure 100% Functional Bento Grid Layout */}
        <div className="grid min-h-0 gap-6 lg:grid-cols-12">
          {/* Full-width and first on purpose: a parked agent is the only thing on this
              page with a running clock, so it outranks the controls below it. Collapses
              to a single line when nothing is waiting. */}
          <div id="requests" className="lg:col-span-12">
            <Requests
              projectId={projectId}
              token={token}
              minutes={minutes}
              busyId={approving}
              onApprove={approve}
              onSessionExpired={onSessionExpired}
            />
          </div>
          {/* Column 1: Project Manifest Card (Span 5) */}
          <div id="manifest" className="flex flex-col gap-6 lg:col-span-5 h-full">
            <motion.section
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="vault-card p-6 h-full flex flex-col justify-between"
            >
              <div className="flex items-center justify-between mb-3 border-b border-[#192837]/10 pb-3">
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-[#7342E2]/10 px-3 py-0.5 font-mono text-[10px] font-bold text-[#7342E2]">
                    Step 1
                  </span>
                  <h3 className="font-heading text-xl font-bold text-[#192837]">
                    Project Manifest
                  </h3>
                </div>
                {files.length > 0 && (
                  <span className="rounded-full bg-[#192837] px-2.5 py-0.5 font-mono text-[11px] font-bold text-white">
                    {files.length} files
                  </span>
                )}
              </div>

              {!isConnected ? (
                <p className="text-[13px] text-[#192837]/70">Connect wallet above to unlock project files.</p>
              ) : files.length === 0 ? (
                <div className="space-y-3">
                  <p className="text-[13px] leading-relaxed text-[#192837]/80">
                    Sign a wallet signature to prove project ownership and decrypt the file tree.
                  </p>
                  <button
                    onClick={unlock}
                    disabled={unlocking}
                    className="btn-accent w-full py-3 text-[13px]"
                  >
                    {unlocking ? 'Signing…' : 'Unlock File List'}
                  </button>
                  {!isOwner && owner && (
                    <p className="rounded-xl bg-rose-500/10 p-2.5 font-mono text-[11px] text-rose-900 font-bold border border-rose-500/20">
                      Not owner wallet. Owner: {short(owner as string)}.
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-[12px] font-medium">
                    <span className="font-bold text-[#192837]">{projectName}</span>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <button onClick={selectAll} className="text-[#7342E2] hover:underline font-semibold">Select All</button>
                      <span>·</span>
                      <button onClick={deselectAll} className="text-[#192837]/50 hover:text-[#192837]">Clear</button>
                    </div>
                  </div>

                  <div className="max-h-[260px] overflow-y-auto rounded-2xl bg-white p-2.5 border border-[#192837]/10 space-y-2">
                    {grouped.map(([dir, group]) => (
                      <div key={dir} className="rounded-xl bg-white p-2 border border-[#192837]/5">
                        <div className="mb-1 font-mono text-[10px] font-bold text-[#192837]/50 uppercase">
                          📁 {dir}
                        </div>
                        <div className="space-y-1">
                          {group.map((f) => {
                            const name = f.path.slice(f.path.lastIndexOf('/') + 1);
                            const on = selected.has(f.path);
                            return (
                              <label
                                key={f.path}
                                className="flex cursor-pointer items-center justify-between rounded-lg p-1.5 hover:bg-[#192837]/5 transition-colors"
                              >
                                <div className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    onChange={(e) => {
                                      const next = new Set(selected);
                                      e.target.checked ? next.add(f.path) : next.delete(f.path);
                                      setSelected(next);
                                    }}
                                  />
                                  <span className={`font-mono text-[12px] ${on ? 'text-[#192837] font-bold' : 'text-[#192837]/70'}`}>
                                    {name}
                                  </span>
                                </div>
                                <span className="font-mono text-[10px] text-[#192837]/40">{f.size}b</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.section>
          </div>

          {/* Column 2: Access & Policy Control Card (Span 7) */}
          <div id="policy-grant" className="flex flex-col gap-6 lg:col-span-7 h-full">
            <motion.section
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
              className="vault-card p-6 h-full flex flex-col justify-between"
            >
              <div className="flex items-center justify-between mb-4 border-b border-[#192837]/10 pb-3">
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-[#7342E2]/10 px-3 py-0.5 font-mono text-[10px] font-bold text-[#7342E2]">
                    Step 2
                  </span>
                  <h3 className="font-heading text-xl font-bold text-[#192837]">
                    Ephemeral Access & Active Policy
                  </h3>
                </div>

                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${live ? 'bg-emerald-500 animate-pulse' : 'bg-[#192837]/20'}`}></span>
                  <span className="font-mono text-[11px] font-bold text-[#192837]/70 uppercase">
                    {live ? 'ACTIVE' : 'DENIED'}
                  </span>
                </div>
              </div>

              <div className="grid gap-6 md:grid-cols-2">
                {/* Issue Grant Controls */}
                <div className="space-y-4">
                  <div>
                    <label className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#192837]/60">
                      Target AI Agent Wallet
                    </label>
                    <input
                      value={agent}
                      onChange={(e) => setAgent(e.target.value.trim())}
                      spellCheck={false}
                      placeholder="0x..."
                      className="w-full rounded-full border border-[#192837]/15 bg-white px-4 py-2 font-mono text-[12px] text-[#192837] outline-none focus:border-[#7342E2]"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#192837]/60">
                      Duration Expiry
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[5, 10, 30, 60].map((m) => (
                        <button
                          key={m}
                          onClick={() => setMinutes(m)}
                          className={`rounded-full py-1.5 font-mono text-[12px] font-bold transition-all ${
                            minutes === m
                              ? 'bg-[#7342E2] text-white shadow-sm'
                              : 'bg-white text-[#192837] hover:bg-[#192837]/5 border border-[#192837]/10'
                          }`}
                        >
                          {m}m
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    onClick={grant}
                    disabled={busy || blocked !== null}
                    className="btn-accent w-full py-3 text-[13px] uppercase tracking-wider"
                  >
                    {busy ? 'Confirming On-Chain…' : `Grant Access (${selected.size} Files)`}
                  </button>

                  {blocked && (
                    <p className="rounded-xl bg-rose-500/10 p-2.5 font-mono text-[11px] font-bold text-rose-900 border border-rose-500/20">
                      {blocked}
                    </p>
                  )}

                  {busy && (
                    <button
                      onClick={() => resetWrite()}
                      className="w-full text-center font-mono text-[11px] font-bold text-[#192837]/70 underline"
                    >
                      Stuck? Reset pending tx.
                    </button>
                  )}
                </div>

                {/* Active Grant Live Countdown Status */}
                <div className="rounded-2xl border border-[#192837]/10 bg-white p-4.5 flex flex-col justify-between space-y-3">
                  <div>
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#192837]/50">
                      Live Contract Status
                    </span>

                    {!live ? (
                      <div className="mt-3 rounded-xl bg-[#F2F2EE] p-4 text-center border border-[#192837]/10">
                        <span className="text-2xl">🚫</span>
                        <h4 className="font-heading mt-1 text-sm font-bold text-[#192837]">Access Refused</h4>
                        <p className="mt-1 font-mono text-[11px] text-[#192837]/60">
                          {!activeGrant
                            ? 'No grant issued yet.'
                            : isRevoked
                              ? 'Revoked on Arbitrum.'
                              : 'Policy timer expired.'}
                        </p>
                      </div>
                    ) : (
                      <div className="mt-2 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[11px] text-[#192837]/60">Grant Hash</span>
                          <span className="font-mono text-[11px] font-bold text-[#192837]">{short(activeGrant!, 6, 4)}</span>
                        </div>

                        <div className="text-center py-2 bg-[#F2F2EE] rounded-xl border border-[#192837]/10">
                          <span className="text-[10px] font-bold text-[#192837]/50 uppercase">Time Remaining</span>
                          <p className="font-mono text-2xl font-extrabold text-emerald-600 tabular-nums">
                            {String(Math.floor(remaining! / 60)).padStart(2, '0')}:
                            {String(remaining! % 60).padStart(2, '0')}
                          </p>
                        </div>

                        <div className="h-2 w-full rounded-full bg-[#192837]/10 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-1000"
                            style={{ width: `${progressPercent}%` }}
                          ></div>
                        </div>
                      </div>
                    )}
                  </div>

                  <button
                    onClick={revoke}
                    disabled={busy || !live}
                    className="w-full rounded-full bg-rose-600 hover:bg-rose-700 py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider text-white transition-all active:scale-95 disabled:opacity-30 shadow-sm"
                  >
                    {busy ? 'Confirming…' : 'Revoke Access Now'}
                  </button>
                </div>
              </div>
            </motion.section>
          </div>

          {/* Full-width On-Chain Audit Ledger (Span 12) */}
          <div id="ledger" className="lg:col-span-12">
            <Ledger files={files} projectId={projectId} registry={registryAddress} />
          </div>
        </div>
      </section>
    </div>
  );
}
