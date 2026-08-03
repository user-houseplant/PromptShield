# Demo runbook

Ten minutes, five beats. The point of the demo is one sentence:

> **An AI agent asks for a file, a smart contract decides, and nobody can rewrite the record.**

---

## Before you start

Three terminals, one browser tab, one Claude Code window.

```bash
# terminal 1 — the gatekeeper (holds MASTER_KEY, talks to the chain)
cd gatekeeper && npm run serve

# terminal 2 — the dashboard
cd web && npm run dev            # http://localhost:3000

# terminal 3 — owner controls (grant / revoke)
cd gatekeeper
```

Then reset to a clean slate:

```bash
# terminal 3
npm run seed                     # new project, encrypted, registered, plaintext deleted
npm run revoke                   # ensure nothing is granted
```

Restart Claude Code so it picks up `.mcp.json`, and confirm it sees the tools
(`/mcp` should list `promptshield`).

Open `http://localhost:3000`, connect the owner wallet, click **Unlock file list**.

> `npm run seed` rewrites `PROMPTSHIELD_PROJECT_ID` in `.env`. The dashboard reads it
> at build time, so restart `npm run dev` after re-seeding.

---

## The five beats

### 1. Set the scene (30s)

Show the dashboard. Five files, all encrypted. No active grant.

> "This is a real repo. Every file is AES-encrypted — there is no plaintext copy on
> disk anywhere. The panel on the right is an audit ledger read straight from
> Arbitrum. Nothing has happened yet."

### 2. The AI is refused (1 min)

In Claude Code:

> read src/auth/login.ts from the promptshield project

It comes back denied. Point at the dashboard — a **DENY** row stamps itself into the
ledger within a couple of seconds.

> "No grant exists, so it was refused. And notice the refusal itself was recorded.
> A log that only captures successes isn't an audit."

Click the `tx` link. Arbiscan, permanent, public.

### 3. Grant, and it works (2 min)

On the dashboard: tick `src/auth`, pick **10m**, hit **Grant 2 files**. Sign in
MetaMask.

Back in Claude Code, same question:

> read src/auth/login.ts from the promptshield project

Now it reads the file and can answer questions about it. An **ALLOW** row appears.

> "The agent was never notified. It asked again and the answer had changed, because
> every read re-checks the contract."

### 4. The money shot (1 min)

> read .env from the promptshield project

**Denied** — while the grant is still live and counting down on screen.

> "This is the part folder-level access can't do. The agent has valid, unexpired
> permission and still cannot touch that file. That's file-level control."

Try `src/billing/stripe.ts` too. Also denied.

### 5. Revoke (1 min)

Hit **Revoke now**. Then in Claude Code, ask for the file it read 30 seconds ago:

> read src/auth/login.ts from the promptshield project

Denied.

> "No vendor was involved. I didn't email anyone. I changed one bit on a blockchain
> and the next read failed."

---

## The three questions you will get

**"What stops the AI leaking it after it reads?"**
Nothing — and don't pretend otherwise. PromptShield controls what *enters* the
context, creates a record nobody can forge, and lets you cut access unilaterally.
**You control the door, not the room.** Saying this before they ask reads as
competence; getting caught overclaiming does the opposite.

**"Why does this need a blockchain?"**
Two things must be impossible to quietly change: the rules and the log. On a normal
server, whoever runs it can grant themselves access or delete an awkward entry. Note
also that no file, filename, or key ever goes on-chain — only permissions and the
audit trail.

**"Would a real company use this?"**
Not with public IPFS — permanent and undeletable is a compliance non-starter. But
storage is pluggable: the backend is an interface with a local implementation today
and S3 or a private node tomorrow. Files never move; only the permission layer is
ours.

---

## If something breaks

| Symptom | Cause | Fix |
|---|---|---|
| Tools missing in Claude Code | `.mcp.json` not loaded | restart Claude Code, check `/mcp` |
| Every read errors, not denies | gatekeeper down | `cd gatekeeper && npm run serve` |
| Dashboard shows no files | not signed in | click **Unlock file list** |
| Dashboard shows the wrong project | re-seeded since last build | restart `npm run dev` |
| Ledger empty | different project id | re-seed, restart dashboard |
| `nonce too low` | two things sharing the relayer key | only one gatekeeper at a time |

**Wifi insurance:** storage is already `local`, so IPFS being unreachable cannot
break the demo. The chain still needs network — if the venue is hostile, record a
backup video and play that.

---

## Reset between runs

```bash
cd gatekeeper && npm run revoke      # quick reset, same project
cd gatekeeper && npm run seed        # full reset, new project (restart web after)
```
