# Demo runbook

Ten minutes, five beats. The point of the demo is one sentence:

> **An AI agent asks for a file, a smart contract decides, and nobody can rewrite the record.**

---

## ⚠️ Launch Claude Code from `~/promptshield-demo`, never from the repo

This is the single most important setup step.

Launched from the PromptShield repo, Claude Code can read the repo's own files with
its ordinary tools — including `.env`, which holds your private keys and `MASTER_KEY`.
It will do exactly that, ignore PromptShield entirely, and the demo proves nothing.
Worse, a judge who notices will conclude the whole thing is theatre.

`~/promptshield-demo` contains nothing but a `.mcp.json`. The agent has **no files on
disk**, so the only way it can see any code is through the PromptShield tools.

---

## Setup

Four terminals.

```bash
# 1 — the gatekeeper (holds MASTER_KEY, talks to the chain). Leave running.
cd ~/Desktop/PromptShield/gatekeeper && npm run serve

# 2 — the dashboard. Leave running.
cd ~/Desktop/PromptShield/web && npm run dev            # http://localhost:3000

# 3 — owner controls
cd ~/Desktop/PromptShield/gatekeeper
npm run seed          # fresh project, encrypted, registered, plaintext deleted
npm run revoke        # guarantee a clean slate

# 4 — the agent. THIS DIRECTORY, not the repo.
cd ~/promptshield-demo && claude
```

In Claude Code, check `/mcp` lists **promptshield** with two tools.

In the browser: connect the **deployer** wallet (`0xF2DB…2B0E` — the project owner,
not the relayer), then click **Unlock file list**.

---

## Phrasing that works

Say **"use the promptshield tools"** explicitly. Without it the model may try to
search a filesystem that has nothing on it, and you get a confusing detour instead of
a clean denial.

---

## The five beats

### 1. Set the scene (30s)

Show the dashboard. Five files, all encrypted. No active grant.

> "This is a real repo. Every file is AES-encrypted — there is no plaintext copy on
> disk anywhere. The panel on the right is an audit ledger read straight from
> Arbitrum. Nothing has happened yet."

### 2. The AI is refused (1 min)

> Use the promptshield tools to read src/auth/login.ts

Denied. A **DENY** row stamps into the ledger within a couple of seconds.

> "No grant exists, so it was refused — and the refusal itself was recorded. A log
> that only captures successes isn't an audit."

Click the `tx` link. Arbiscan, permanent, public.

### 3. Grant, and it works (2 min)

Dashboard: tick `src/auth`, pick **10m**, **Grant 2 files**, sign in MetaMask.

> Use the promptshield tools to read src/auth/login.ts

It reads the file and can answer questions about it. An **ALLOW** row appears.

> "The agent was never notified. It asked again and the answer had changed, because
> every read re-checks the contract."

### 4. The money shot (1 min)

> Use the promptshield tools to read .env

**Denied** — while the grant is still live and counting down on screen.

> "This is what folder-level access can't do. The agent has valid, unexpired
> permission and still cannot touch that file."

Try `src/billing/stripe.ts` too. Also denied.

### 5. Revoke (1 min)

Hit **Revoke now**. The panel flips to *"Revoked. The agent is denied on its next
read."* Then:

> Use the promptshield tools to read src/auth/login.ts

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
storage is pluggable: an interface with a local implementation today, S3 or a private
node tomorrow. Files never move; only the permission layer is ours.

---

## If something breaks

| Symptom | Cause | Fix |
|---|---|---|
| Agent reads files without asking permission | launched from the repo | quit, `cd ~/promptshield-demo`, relaunch |
| Agent searches for files instead of using tools | prompt too vague | say "use the promptshield tools" |
| Tools missing in Claude Code | `.mcp.json` not loaded | restart Claude Code, check `/mcp` |
| Every read errors instead of denying | gatekeeper down | terminal 1: `npm run serve` |
| Grant button greyed out | it says why, in red beneath it | follow that message |
| Wallet: "max fee per gas less than base fee" | stale wallet gas estimate | Settings → Advanced → Clear activity tab data |
| Dashboard shows no project | gatekeeper down, or nothing seeded | `npm run serve`, then `npm run seed` |
| Grant/revoke won't go through the UI | wallet trouble | `npm run grant` / `npm run revoke` in terminal 3 |

**Wifi insurance:** storage is already `local`, so IPFS being unreachable cannot
break the demo. The chain still needs network — record a backup video.

---

## Reset between runs

```bash
cd ~/Desktop/PromptShield/gatekeeper
npm run revoke      # quick reset, same project
npm run seed        # full reset, new project (no restarts needed anywhere)
```
