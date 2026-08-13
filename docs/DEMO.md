# Demo runbook

Ten minutes, six beats. The point of the demo is one sentence:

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

Four terminals. **Seed before starting the gatekeeper** — see the warning below.

```bash
# 3 — owner controls. RUN THIS FIRST.
cd ~/Desktop/PromptShield/gatekeeper
npm run seed          # fresh project, encrypted, registered, plaintext deleted

# 1 — the gatekeeper (holds MASTER_KEY, talks to the chain). Leave running.
cd ~/Desktop/PromptShield/gatekeeper && npm run serve

# 2 — the dashboard. Leave running.
cd ~/Desktop/PromptShield/web && npm run dev            # http://localhost:3000

# 4 — the agent. THIS DIRECTORY, not the repo.
cd ~/promptshield-demo && claude
```

> **Seeding requires a gatekeeper restart.** `npm run seed` mints a new project and
> writes `PROMPTSHIELD_PROJECT_ID` into `.env`, but the gatekeeper reads that variable
> once at startup and serves it from `/config`. A gatekeeper left running across a seed
> hands the old project id to both the dashboard and the agent — grants land on a
> project nobody is reading, and every read is denied for no visible reason.
>
> `npm run revoke` does *not* have this problem; it operates on the current project.

In Claude Code, check `/mcp` lists **promptshield** with two tools.

In the browser: connect the **deployer** wallet (`0xF2DB…2B0E` — the project owner,
not the relayer), then click **Unlock file list**.

> **Unlocking is what arms the access-request panel.** Until you do it the console has
> no gatekeeper session, so it cannot poll — and the gatekeeper, seeing no console, goes
> back to refusing denied reads instantly instead of asking you. That is the correct
> behaviour when nobody is watching, but it is a confusing one to hit by accident
> mid-demo. Unlock first, and leave the tab open.
>
> If you want the original always-instant denials back, set `ASK_ON_DENY=false` and
> restart the gatekeeper.

---

## Phrasing that works

Say **"use the promptshield tools"** explicitly. Without it the model may try to
search a filesystem that has nothing on it, and you get a confusing detour instead of
a clean denial.

---

## The six beats

### 1. Set the scene (30s)

Show the dashboard. Five files, all encrypted. No active grant.

> "This is a real repo. Every file is AES-encrypted — there is no plaintext copy on
> disk anywhere. The panel on the right is an audit ledger read straight from
> Arbitrum. Nothing has happened yet."

### 2. The AI is refused (1 min)

> Use the promptshield tools to read src/auth/login.ts

Two things happen at once. A **DENY** row stamps into the ledger within a couple of
seconds — *and* a card appears in **Access requests**, because the agent is allowed to
ask. Click **Refuse**.

> "No grant exists, so the contract refused — and the refusal was recorded before
> anyone got a vote on it. A log that only captures successes isn't an audit."

Click the `tx` link. Arbiscan, permanent, public.

> The DENY is written the instant the chain decides, not after you click. That ordering
> is deliberate: the ledger records what the protocol did, not what you eventually
> allowed.

### 3. Grant, and it works (2 min)

Dashboard: tick `src/auth`, pick **10m**, **Grant 2 files**, sign in MetaMask.

> Use the promptshield tools to read src/auth/login.ts

It reads the file and can answer questions about it. An **ALLOW** row appears.

> "The agent was never notified. It asked again and the answer had changed, because
> every read re-checks the contract."

### 4. It asks, you decide (1.5 min)

> Use the promptshield tools to read src/billing/stripe.ts

The agent does **not** fail. A card appears in **Access requests** — the path, the
agent's own stated reason, and a countdown showing it is still on the line.

> "The owner had to guess which files the agent would need, and guessed wrong. Before,
> that ended the task. Now the agent is standing at the door, still holding its place."

Click **Approve**. Sign. Within a few seconds the agent finishes the read it started —
same tool call, no retry, no lost context. The ledger shows **DENY** then **ALLOW**.

> "Two rows, both true. The protocol refused, a human overrode it, and the record shows
> the sequence. And the agent never had to start over."

### 5. The money shot (1 min)

> Use the promptshield tools to read .env

The card appears again. This time click **Refuse**.

The agent stops immediately and reports the refusal — while the grant is still live and
counting down on screen.

> "This is what folder-level access can't do. The agent has valid, unexpired permission,
> it asked politely, and it still cannot touch that file. And it won't ask again — a
> refusal sticks for three minutes so it can't nag."

### 6. Revoke (1 min)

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
| Agent denied instantly, no card appears | console not unlocked, or tab closed | click **Unlock file list**, leave the tab open |
| Agent sits ~50s then reports "not decided yet" | nobody clicked | approve or refuse the card; the agent retries fine |
| Card won't come back for a file | that file was refused (3 min cooldown) | wait it out, or grant it directly by ticking it |
| Approving lost the agent's other files | should not happen — approval unions with live scope | check the ledger; re-grant by ticking everything |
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
npm run revoke      # quick reset, same project — nothing to restart
npm run seed        # full reset, new project — RESTART THE GATEKEEPER after this
```

Between takes, prefer `npm run revoke`. It resets the demo to its opening state in one
command with no restarts, which is what you want if a run goes wrong in front of people.
