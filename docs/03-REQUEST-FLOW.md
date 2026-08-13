# Document C — Request Flow

**Status:** 🔒 FROZEN. Changes must be announced to everyone, not made silently.

**Amendment 1 — access requests.** A denial no longer always ends the call. It can park
while the owner is asked, and resume if they approve. Parts 1, 2 and the latency budget
are unchanged; the new behaviour is Part 2b, and it only ever runs *after* step 7a has
already been decided and logged. Nothing about who decides changed — the chain still
does. What changed is that a human can now answer within the same tool call.

How an AI agent gets a file, end to end.

---

## The rule everything else serves

> **The agent never receives a decryption key.** It receives plaintext, for one
> file, for one request. Keys never leave the gatekeeper.

Hand the agent a key and it keeps that key forever — your revoke button becomes
theatre, because the agent can decrypt whatever it already holds regardless of what
the chain says. Because every read re-checks the chain and no key ever escapes,
revocation is genuinely enforced. This single rule is the difference between an
access-control protocol and a demo that collapses under the first hard question.

---

## Part 1 — Authentication (once per session)

The gatekeeper must know *which agent* is asking. Wallet signature, no passwords.

```
1. MCP → POST /auth/nonce { address }
        ← { nonce, expiresAt }

2. Agent signs (EIP-191 personal_sign):
        "PromptShield wants you to sign in.
         Address: 0x…
         Nonce: <nonce>
         Issued: <ISO timestamp>"

3. MCP → POST /auth/verify { address, nonce, signature }
        gatekeeper recovers the signer, compares to `address`
        ← { sessionToken, expiresAt }

4. All later calls carry: Authorization: Bearer <sessionToken>
```

**Rules:**
- Nonce is single-use and expires in 5 min → prevents replay
- Delete the nonce on use, whether verification passed or failed
- Session TTL 15 min (`SESSION_TTL_SECONDS`)
- The agent's private key lives in MCP config and signs nothing but this message
- The agent wallet **never sends a transaction**, so it needs no gas

---

## Part 2 — Reading a file

```
1.  Agent calls MCP tool: read_file(projectId, path)

2.  MCP → GET /file?projectId=…&path=…   (Bearer session token)

3.  Gatekeeper resolves session → agent address
       ↳ no/expired session → 401, re-auth

4.  Normalize path, look up in the cached decrypted manifest → fileId
       ↳ not in manifest → 404 "no such file in project"

5.  Chain: get_active_grant(projectId, agent) → grantId        [view, free]

6.  Chain: verify_permission(grantId, fileId) → bool            [view, free]

7a. false → return denial text to the agent
7b. true  → fetch blob (cache → IPFS)
            verify sha256 against manifest
            fileKey = HKDF(MASTER_KEY, projectId ++ fileId)
            AES-256-GCM decrypt
            return plaintext

8.  Fire-and-forget: request_access(projectId, agent, fileId)
    → contract recomputes the verdict itself and emits AccessRequested
```

**Step 8 runs on both paths.** A log that records only successes is not an audit.

**Step 8 never blocks.** It is queued and returned from immediately. If the agent
waited for block confirmation, every read would stall for seconds and the product
would feel broken.

---

## Part 2b — When the answer is no (access requests)

The problem this solves: the owner has to pick the agent's files *before* the agent
runs, which means guessing. Guess short and the agent hits a wall mid-task. The human
then grants the missing file, but the agent has already lost the thread and re-reasons
its way back — the user pays for the same context twice.

So step 7a gets a second half:

```
7a. false → log the denial (step 8, immediately — this is not deferred)
          → open a request: { projectId, agent, path, fileId, reason }
          → hold the HTTP response open

          meanwhile:
            • console polls GET /requests and shows a card
            • owner clicks Approve → grantPermission tx → chain flips
              gatekeeper's poll sees it → decrypt → 200 with the file
            • owner clicks Refuse → POST /requests/deny → 403 at once
            • nobody answers in REQUEST_WAIT_SECONDS → 403 "still pending"
```

**Approval is a transaction, not an API call.** The dashboard tells the gatekeeper
nothing when it approves — it sends `grantPermission` and the gatekeeper notices the
chain flipped. `/requests/deny` exists only to end the wait early, so a human "no" is
instant rather than a 50-second silence. A gatekeeper that trusted the dashboard's word
on approval would be a second authority, and the whole point is that there is one.

**Rules:**
- The denial is logged the moment it happens, before anyone is asked to reconsider.
  An approved request produces a second entry, so the ledger reads DENY → ALLOW. Both
  are true, and hiding the refusal would make the log a record of outcomes rather than
  of decisions.
- The wait re-reads the contract on a timer and **must not** write to the audit log,
  or one pending request buries the ledger in noise.
- A path not in the manifest 404s and never raises a card. Otherwise an agent could
  probe for filenames and read the answer off the owner's screen.
- A refusal starts a cooldown (`DENY_COOLDOWN_SECONDS`), so the agent asking again on
  its next turn is refused without re-interrupting the human.
- One card per (agent, path). A retrying agent must not be able to multiply itself.
- If no console has polled in 30s, denials return immediately. With nobody able to
  approve, parking is pure dead time.
- The card outlives the agent's wait (`REQUEST_TTL_SECONDS`), so an owner who stepped
  away can still approve — the agent gets it on its next attempt.

**Turning it off:** `ASK_ON_DENY=false` restores the original behaviour exactly.

| Setting | Default | What it controls |
|---|---|---|
| `ASK_ON_DENY` | `true` | Whether a denial asks a human at all |
| `REQUEST_WAIT_SECONDS` | `50` | How long the agent's call is held. Keep under the MCP client's tool timeout |
| `REQUEST_TTL_SECONDS` | `300` | How long the card stays actionable |
| `DENY_COOLDOWN_SECONDS` | `180` | How long a refusal suppresses the same ask |

---

## Latency budget

| Step | Cost |
|---|---|
| 3 — session lookup | in-memory, ~0 |
| 4 — manifest lookup | in-memory (cached), ~0 |
| 5 + 6 — two view calls | ~100–300 ms, **free** |
| 7b — blob fetch, cached | ~1 ms |
| 7b — blob fetch, cold IPFS | 200 ms – 2 s |
| 7b — decrypt | ~1 ms |
| 8 — audit write | **0 (async)** |

Target: **under 500 ms warm.** Permission checks are free because they are view
calls; only logging costs gas, and it is off the critical path.

---

## `list_accessible_files`

Same auth, then: for each file in the manifest, `verify_permission(grantId, fileId)`,
return only the passes.

**The agent must not see the full file tree** — that is itself a leak. If the AI can
enumerate `src/billing/`, you have given away structure even while denying contents.

Optimization if this feels slow: read `PermissionGranted` event args for the grant
instead of looping view calls.

---

## Denial messages

These are surfaced verbatim to the human by the AI, and they will be on screen
during the demo. Write them deliberately.

| Cause | Message |
|---|---|
| No grant | `Access denied: no active grant for this agent on project <name>.` |
| Not in scope | `Access denied: <path> is not in your granted scope (grant <id>, expires <time>).` |
| Expired | `Access denied: grant <id> expired at <time>.` |
| Revoked | `Access denied: grant <id> was revoked by the project owner.` |
| Refused by the owner | `Access denied: the project owner reviewed your request for <path> and refused it. Do not retry — tell the user and continue without this file.` |
| Nobody answered | `Access to <path> was requested from the project owner, who has not decided yet. Ask the user to approve it in the PromptShield console, then call read_file again.` |
| Already refused | `… The owner was already asked for this file and declined. Do not ask again for <n>s …` |
| No console open | `… No PromptShield console is open, so nobody can approve it — ask the user to open one.` |

Distinguishing *expired* from *revoked* from *not in scope* costs nothing and makes
the demo legible to an audience.

The request-flow messages carry an instruction as well as a verdict, because the model
acts on them. "Refused, do not retry" stops a loop; a bare "denied" invites the agent to
try the same path three more ways.

---

## Error handling

| Condition | Response | Logged on-chain? |
|---|---|---|
| Bad/expired session | 401 | no — not an access attempt |
| Path not in manifest | 404 | no — file doesn't exist |
| No grant / expired / revoked / out of scope | 403 + message | **yes** |
| IPFS fetch fails | 503, retry | no |
| sha256 mismatch | 500, **fail loudly** | no |
| Decrypt auth-tag fails | 500, **fail loudly** | no |
| Audit-log tx fails | request still succeeds, queue retry | retried |

Steps 5–6 failing = a real access decision → logged. Infrastructure failures are not
access decisions → not logged. Keep the audit trail meaningful.

---

## What must be true for this to hold

- [ ] The agent has **no filesystem path** to plaintext. Only encrypted blobs exist
      on disk. If plaintext sits in a folder the agent can reach, everything here is
      decoration.
- [ ] The MCP server is the only door — no other endpoint returns file contents
      without the same checks.
- [ ] `MASTER_KEY` never leaves the gatekeeper process.
- [ ] The relayer wallet is separate from the deployer wallet — shared nonces race
      and silently drop audit writes.

---

## Demo mapping

| Beat | Path through this document |
|---|---|
| AI denied before any grant | step 5 → zero grantId → 7a |
| Grant, then AI reads auth file | 5 → 6 true → 7b |
| AI asks for a file it needs, owner approves | 7a → Part 2b → chain flips → 7b, same call |
| AI denied `.env` despite valid grant | 7a → Part 2b → owner refuses ← **the money shot** |
| Revoke, AI retries the same file | 6 false on revoked → 7a |

Every beat is the same code path with a different chain answer. Nothing is special-
cased for the demo.
