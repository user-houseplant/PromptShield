'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
    <section>
      <h2 className="mb-3 flex items-baseline justify-between border-b border-hairline pb-2 font-mono text-[13px] font-600 tracking-[0.18em] uppercase">
        Access requests
        {requests.length > 0 && <span className="text-accent">{requests.length} waiting</span>}
      </h2>

      {error && <p className="mb-3 font-mono text-[12px] text-deny">{error}</p>}

      {requests.length === 0 ? (
        <p className="font-mono text-[12px] leading-relaxed text-slate">
          Listening. An agent that hits a file outside its grant asks here instead of failing.
        </p>
      ) : (
        <ul className="space-y-3">
          {requests.map((r) => {
            const waiting = Math.max(0, Math.ceil((r.waitUntil - now) / 1000));
            const busy = busyId === r.id;
            return (
              <li key={r.id} className="stamp-in border-2 border-accent bg-surface p-3.5">
                <div className="flex items-baseline justify-between gap-3 font-mono text-[11px]">
                  <span className="tracking-[0.14em] text-accent uppercase">
                    {waiting > 0 ? 'Agent waiting' : 'Agent gave up'}
                  </span>
                  <span className="tabular-nums text-slate">
                    {waiting > 0 ? `${waiting}s` : `${r.agent.slice(0, 6)}…`}
                  </span>
                </div>

                <p className="mt-2 font-mono text-[14px] break-all">{r.path}</p>

                <p className="mt-1.5 text-[13px] leading-snug text-slate">
                  {r.reason ? `“${r.reason}”` : <span className="italic">No reason given.</span>}
                </p>

                {waiting === 0 && (
                  <p className="mt-2 font-mono text-[11px] leading-relaxed text-slate">
                    It stopped waiting, but approving still grants the file for its next attempt.
                  </p>
                )}

                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => onApprove(r)}
                    disabled={busy}
                    className="flex-1 bg-accent py-2 font-mono text-[12px] tracking-[0.08em] text-white uppercase transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    {busy ? 'Confirming…' : `Approve · ${minutes}m`}
                  </button>
                  <button
                    onClick={() => refuse(r)}
                    disabled={busy}
                    className="flex-1 border-2 border-deny py-2 font-mono text-[12px] tracking-[0.08em] text-deny uppercase transition-colors hover:bg-deny hover:text-white disabled:opacity-40"
                  >
                    Refuse
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
