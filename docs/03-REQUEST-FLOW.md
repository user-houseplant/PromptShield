# Document C — Request Flow

**Status:** 🔒 FROZEN. Changes must be announced to everyone, not made silently.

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

Distinguishing *expired* from *revoked* from *not in scope* costs nothing and makes
the demo legible to an audience.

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
| AI denied `.env` despite valid grant | 6 false on scope → 7a ← **the money shot** |
| Revoke, AI retries the same file | 6 false on revoked → 7a |

Every beat is the same code path with a different chain answer. Nothing is special-
cased for the demo.
