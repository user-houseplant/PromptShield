'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { Hex } from 'viem';
import { type AccessRequest, SessionExpired, denyRequest, fetchRequests } from '@/lib/chain';

const POLL_MS = 1_500;

/**
 * Agents currently stopped at the door, waiting for a human.
 *
 * The panel is the counterweight to pre-emptive granting. Guessing an agent's file list
 * up front means guessing wrong, and a wrong guess used to end the agent's task. Here
 * the denial becomes a question the owner answers in one click, and the agent's own read
 * call resumes with the file.
 *
 * The poll runs whether or not anything is pending — it is what tells the gatekeeper a
 * console is open. Stop polling and agents go back to failing immediately on a denial,
 * which is the correct behaviour when nobody is watching, but a confusing one to hit by
 * accident.
 */
export function Requests({
  projectId,
  token,
  minutes,
  busyId,
  onApprove,
  onSessionExpired,
}: {
  projectId: Hex | null;
  token: string | null;
  minutes: number;
  busyId: string | null;
  onApprove: (request: AccessRequest) => void;
  onSessionExpired: () => void;
}) {
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const poll = useCallback(async () => {
    if (!projectId || !token || inFlight.current) return;
    inFlight.current = true;
    try {
      setRequests((await fetchRequests(projectId, token)).requests);
      setError(null);
    } catch (e) {
      if (e instanceof SessionExpired) onSessionExpired();
      else setError((e as Error).message);
    } finally {
      inFlight.current = false;
    }
  }, [projectId, token, onSessionExpired]);

  useEffect(() => {
    if (!projectId || !token) return;
    void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, token, poll]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  async function refuse(request: AccessRequest) {
    if (!projectId || !token) return;
    // Drop it from the list immediately. The agent is released the moment the gatekeeper
    // hears this, and a card that lingers reads as a button that did nothing.
    setRequests((prev) => prev.filter((r) => r.id !== request.id));
    try {
      await denyRequest(projectId, request.id, token);
    } catch (e) {
      if (e instanceof SessionExpired) onSessionExpired();
      else setError((e as Error).message);
      void poll();
    }
  }

  if (!token) return null;

  return (
    <motion.section
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      className="vault-card p-6"
    >
      <div className="mb-4 flex items-center justify-between border-b border-[#192837]/10 pb-3">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-[#7342E2]/10 px-3 py-0.5 font-mono text-[10px] font-bold text-[#7342E2]">
            Live
          </span>
          <h3 className="font-heading text-xl font-bold text-[#192837]">Agent Access Requests</h3>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              requests.length ? 'animate-pulse bg-[#7342E2]' : 'bg-emerald-500'
            }`}
          />
          <span className="font-mono text-[11px] font-bold text-[#192837]/70 uppercase">
            {requests.length ? `${requests.length} waiting` : 'Listening'}
          </span>
        </div>
      </div>

      {error && (
        <p className="mb-3 rounded-xl border border-rose-500/20 bg-rose-500/10 p-2.5 font-mono text-[11px] font-bold text-rose-900">
          {error}
        </p>
      )}

      {requests.length === 0 ? (
        <p className="text-[13px] leading-relaxed text-[#192837]/70">
          An agent that hits a file outside its grant asks here instead of failing. Approving resumes the read it
          already started — no retry, no lost context.
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          <AnimatePresence initial={false}>
            {requests.map((r) => {
              const waiting = Math.max(0, Math.ceil((r.waitUntil - now) / 1000));
              const busy = busyId === r.id;
              return (
                <motion.li
                  key={r.id}
                  layout
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                  className="rounded-2xl border border-[#7342E2]/30 bg-white p-4 shadow-sm"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-mono text-[10px] font-bold tracking-wider text-[#7342E2] uppercase">
                      {waiting > 0 ? 'Agent waiting' : 'Agent gave up'}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#192837]/50">
                      {waiting > 0 ? `${waiting}s` : `${r.agent.slice(0, 6)}…`}
                    </span>
                  </div>

                  <p className="mt-2 font-mono text-[13px] font-bold break-all text-[#192837]">{r.path}</p>

                  <p className="mt-1.5 text-[12px] leading-snug text-[#192837]/70">
                    {r.reason ? `“${r.reason}”` : <span className="italic">No reason given.</span>}
                  </p>

                  {waiting === 0 && (
                    <p className="mt-2 font-mono text-[10px] leading-relaxed text-[#192837]/50">
                      It stopped waiting, but approving still grants the file for its next attempt.
                    </p>
                  )}

                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => onApprove(r)}
                      disabled={busy}
                      className="btn-accent flex-1 py-2 font-mono text-[11px] tracking-wider uppercase"
                    >
                      {busy ? 'Confirming…' : `Approve · ${minutes}m`}
                    </button>
                    <button
                      onClick={() => refuse(r)}
                      disabled={busy}
                      className="flex-1 rounded-full bg-rose-600 py-2 font-mono text-[11px] font-bold tracking-wider text-white uppercase shadow-sm transition-all hover:bg-rose-700 active:scale-95 disabled:opacity-30"
                    >
                      Refuse
                    </button>
                  </div>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </motion.section>
  );
}
