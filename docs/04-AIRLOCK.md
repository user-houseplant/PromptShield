# Document D — The Airlock (proposal)

**Status:** 🟡 PROPOSAL. Not frozen, not built. Written to be argued with.

Documents A, B and C describe a **vault**: a project is encrypted once and lives that
way, and plaintext exists only inside the gatekeeper's memory, one file at a time.
That is a strong claim and it demos beautifully, but you cannot develop in it. There
is nowhere for your editor, your compiler, or your test runner to look.

This document describes an **airlock** instead: your project is ordinary plaintext on
your machine while *you* are working. When an agent session begins, the plaintext is
withdrawn; the agent works only through the gatekeeper door; when the session ends,
the plaintext comes back with the agent's changes folded in.

---

## What this trades away — read this before anything else

The vault claims: *the encrypted blobs are the only copy.*
The airlock claims: *the agent only ever saw what you granted.*

The second is smaller. It is still worth having — it is the entire per-file, per-agent,
revocable, audited story — but it is no longer true that plaintext does not exist on
disk. It normally does. It is absent only during a session.

> ### ⚠️ Do not present the airlock with the vault's sentence
> "Encrypted blobs are the only copy" becomes false the moment this ships. Saying it
> anyway is the kind of claim a judge or a customer checks, and being caught
> overstating the guarantee costs more than the guarantee was worth.

| | Vault (built) | Airlock (this doc) |
|---|---|---|
| Plaintext on disk | never | when you are working, not when an agent is |
| Can you actually develop? | no | yes |
| Agent gets files via | `read_file` only | `read_file` only |
| Agent creates files via | nothing | `write_file` → owner approves |
| Guarantee | blobs are the only copy | the agent saw only what was granted |
| Demo strength | strongest | weaker, but real |

**Recommendation stands: demo the vault, ship the airlock after.** The state machine
below is additive — the vault is simply the airlock with `unseal` never called.

---

## The state machine

A project is in exactly one state, recorded in `vault-state.json` next to the blob
store and exposed at `GET /state`.

```
                seal (owner)
   OPEN  ─────────────────────────►  SEALED
     ▲                                  │
     │                                  │  agent runs, reads via read_file,
     │                                  │  writes staged via write_file
     │        unseal (owner)            │
     └──────────────────────────────────┘
```

| State | Plaintext at project root | Agent may run | Owner may edit |
|---|---|---|---|
| `OPEN` | yes, complete | **no** | yes |
| `SEALED` | no | yes | no |

There is no third state where both are true. If an agent could run while the tree is
`OPEN`, it would read the files directly with its own tools and never touch
PromptShield — every permission check bypassed, the ledger empty, and nobody would
notice because it all still works.

**`SEALED` is not "encrypted".** Files are encrypted in both states. `SEALED` means
*the plaintext has been removed from the project root*. That is the property the whole
design turns on, and naming it after encryption invites the wrong mental model.

---

## `seal` — the dangerous operation

Seal deletes the user's real code. Everything below exists because of that one fact.

```
1.  Refuse if state is already SEALED.
2.  Walk the project root, classifying every entry (see the table below).
3.  For each file to encrypt:
       plaintextSha256 = sha256(plaintext)
       unchanged since the last seal → reuse the existing manifest entry, skip
       changed or new → encrypt, put(), record the entry
4.  Build the manifest with the EXISTING projectSalt.
5.  Encrypt + upload the manifest → newCID
6.  VERIFY: for every entry, get(cid) → check sha256 → decrypt → compare bytes
       to the plaintext still on disk. Any mismatch aborts and deletes nothing.
7.  Move the set-aside entries out of the project root.
8.  Only now: delete the plaintext that step 6 proved is recoverable.
9.  Owner tx: update_manifest(projectId, newCID)
10. state = SEALED
```

**Step 6 is not optional and does not run "in dev only".** A seal that loses one file
once destroys all trust in the tool, permanently. Verify by reading the blob back out
of storage and decrypting it — not by trusting the buffer you just encrypted, which
proves nothing about whether the write landed.

### Classification — what happens to each thing in the tree

`walk()` today silently drops files over 1 MB (`manifest.ts:63`) and skips a fixed
directory list (`manifest.ts:52`). Under the vault, silently-skipped files were
harmless. Under the airlock, **anything skipped and then deleted is gone forever.**

| Category | Examples | Seal does | Why |
|---|---|---|---|
| **Encrypt** | source, config, `.env`, docs | into the manifest, plaintext deleted | the protected surface |
| **Set aside** | `.git/`, files > `MAX_FILE_BYTES`, binary assets | moved to a sibling vault dir, restored on unseal | must survive, cannot or should not be manifest entries |
| **Leave** | `node_modules/` | untouched | third-party, huge, regenerable, and not yours to protect |
| **Delete** | `dist/`, `build/`, `.next/`, `target/` | deleted, not archived | derived from your source, so leaving them leaks it |

> ### ⚠️ `.git/` is a complete plaintext copy of your project
> Seal the tree and leave `.git` behind and the agent runs
> `git show HEAD:src/auth/login.ts` and reads anything it likes, with no grant and no
> ledger entry. `.git` **must** leave the project root, and restoring it intact on
> unseal is the difference between a usable tool and one that eats your history.

### Refuse to seal when

- The working tree has uncommitted changes **and** `--force` was not passed. Seal is
  reversible in principle and terrifying in practice; a clean tree means git is a
  second safety net.
- Any file cannot be read (permissions, broken symlink).
- Storage `put()` fails for any file.
- Step 6 fails for any file.

Failure leaves the tree exactly as it was found. Partial seals are the worst outcome:
half your code encrypted, half on disk, and no clear state to recover to.

---

## `unseal`

```
1.  Refuse if state is not SEALED.
2.  Refuse if an agent session is active.
3.  Fetch the manifest via the on-chain CID (never a local cache alone — the chain is
    the authority on which manifest is current).
4.  Materialize: for each entry, get(cid) → verify sha256 → decrypt → write to
    <root>/<path>
5.  Restore the set-aside entries, .git included.
6.  state = OPEN
```

**Unseal is an owner action, taken in the console.** It is not a session-end hook, not
an MCP tool, and nothing the agent can reach. The agent asking to end its session must
not be the thing that causes a full-project decrypt to disk — that is a two-step path
from "the agent holds no key" to "the agent has everything on its next run."

A `SessionEnd` hook may *notify* the console that the agent is done. It may not unseal.

---

## Agent writes while sealed

Unchanged from the Amendment 2 sketch, and it slots in here without modification.

```
1.  Agent calls write_file(path, content, reason)
2.  Gatekeeper normalizes the path
3.  There is no such thing as a pre-granted write — every call raises an owner card,
    reusing the RequestQueue from requests.ts unchanged
4.  Owner approves → encrypt, put(), hold in staged-changes
    Owner refuses  → 403, cooldown, same as a denied read
5.  Owner clicks Commit in the console → one update_manifest tx covering all staged
    files → they become ordinary manifest entries
6.  Uncommitted staged files materialize at unseal anyway, marked as agent-authored
```

**Write permission is never inherited from a read grant, in either direction.** Being
allowed to read `src/auth/login.ts` must not imply rewriting it, and an agent could
destroy `.env` without ever having been able to read it.

**Log the write when it is requested, not when it is committed.** D3's argument is that
the ledger records *decisions*; the decision happens when the owner answers the card.

---

## Confinement — the honest limit

The airlock's boundary is the filesystem. The agent has a shell.

Sealing the project root accomplishes nothing if the agent can `cat` the set-aside
`.git` archive, or read the blob store, or find yesterday's copy in `~/Downloads`. The
vault had this problem too and papered over it by having no plaintext anywhere; the
airlock cannot, because plaintext exists — just elsewhere.

Three levels, and you should say out loud which one you are claiming:

| Level | Mechanism | Honest description |
|---|---|---|
| **1. Cooperative** | `PreToolUse` hook denying `Write`/`Edit` in the project root; set-aside dir outside the agent's cwd | a speed bump; a cooperating client, not a boundary |
| **2. Confined** | agent runs as a separate unix user with no read access to the vault dir | a real boundary on one machine |
| **3. Isolated** | agent runs in a container mounting only its empty working dir | the boundary the design assumes |

Level 1 is an afternoon and worth doing immediately regardless of this document — it
stops the accidental case, where the agent writes plaintext into a sealed tree because
nothing told it not to. Levels 2 and 3 are what make the claim true. Ship 1, document
that it is 1, and do not describe it as 2.

---

## Spec amendments this requires

Documents A, B and C are frozen; these must be announced, not slipped in.

**Doc B — manifest entry gains `plaintextSha256`.**
Today `sha256` is of the *ciphertext* (`manifest.ts:31`), and `encrypt()` uses a fresh
random IV per call (`crypto.ts:45`). An unchanged file therefore produces different
ciphertext, a different hash, and a different CID on every single seal. There is no way
to ask "did this file change?" Without this field every seal re-encrypts and re-uploads
the entire project and burns an `update_manifest` tx to say nothing changed.

*Objection to answer first:* a plaintext hash in the manifest lets anyone holding the
manifest confirm a guess about a file's contents. The manifest is itself encrypted and
only the gatekeeper decrypts it, so the exposure is the same as the paths it already
contains — but it should be a decision, not an accident.

**Doc C — `write_file` and Part 2c.** The request flow gains a second verb. Part 2b's
queue, TTL, cooldown and one-card-per-(agent, path) rules apply unchanged.

**Doc A — nothing.** Notable and deliberate: the airlock needs **no contract change**.
`update_manifest` already exists and is already owner-only, which is exactly the
authority boundary the commit step needs. If the audit trail should distinguish a write
from a read, that is a doc A amendment — evaluate it separately, and remember the WASM
build is at 19.9 KB of ~24 KB.

---

## Build phases

Each phase is independently useful and independently testable. Do not start the next
until the previous one round-trips.

### Phase 0 — make re-ingest possible
- [ ] Add `plaintextSha256` to `ManifestEntry`, populate in `buildManifest()`
- [ ] `buildManifest()` accepts a previous manifest and reuses unchanged entries
- [ ] Test: seal twice with no edits → identical entries, zero new blobs

### Phase 1 — seal / unseal, no agent involved
- [ ] `classify(root)` → the four-category split, as a pure function over a file list
- [ ] `npm run seal -- <dir>` with the full verify-then-delete order
- [ ] `npm run unseal -- <dir>`
- [ ] Set-aside dir handling, `.git` included
- [ ] `vault-state.json` + `GET /state`
- [ ] **Test: seal → unseal reproduces the tree byte-for-byte, `.git` intact**

### Phase 2 — writes
- [ ] `write_file` MCP tool, description written for a model that must not retry
- [ ] Staged-changes store in the gatekeeper
- [ ] Reuse `RequestQueue` for the owner card, with a verb field
- [ ] Console: staged list with a diff, Commit button → `update_manifest`
- [ ] Staged files materialize at unseal even if never committed

### Phase 3 — session lifecycle
- [ ] Console shows OPEN / SEALED prominently; Seal and Unseal buttons
- [ ] Gatekeeper refuses `read_file` when state is `OPEN` — the tree is right there,
      and answering would imply a protection that is not in force
- [ ] `SessionStart` hook warns loudly if the project is `OPEN`
- [ ] `SessionEnd` hook notifies the console; **does not unseal**

### Phase 4 — confinement
- [ ] `PreToolUse` hook denying `Write`/`Edit` under a sealed root, pointing the agent
      at `write_file`
- [ ] Set-aside dir placed outside the agent's reachable tree
- [ ] README states which confinement level is actually in force

---

## Test cases that must pass

- [ ] Seal → unseal → every file byte-identical, including `.env`
- [ ] Seal → unseal → `git log` and `git status` work and show the pre-seal history
- [ ] A 5 MB binary asset survives seal → unseal
- [ ] Storage failure mid-seal → **nothing deleted**, tree intact, clear error
- [ ] Verify-step failure → nothing deleted
- [ ] Seal twice with one file edited → exactly one new blob
- [ ] Salt is identical across seals; grants issued before a seal still resolve after
- [ ] `read_file` while `OPEN` → refused
- [ ] Agent cannot reach `seal`, `unseal`, or the staged-changes store
- [ ] Write approved → committed → readable by a subsequent `read_file` under a grant
- [ ] Write approved but never committed → present after unseal, marked agent-authored

---

## What must be true for this to hold

- [ ] Seal never deletes a byte it has not read back out of storage and decrypted.
- [ ] `.git` never remains in a sealed root.
- [ ] Unseal is reachable only by the owner, from the console.
- [ ] The agent's working directory is not the project root, and the set-aside
      directory is not beneath it.
- [ ] `MASTER_KEY` still never leaves the gatekeeper.
- [ ] The README names the confinement level honestly.

---

## Open questions

1. **Does `read_file` work while `OPEN`?** Phase 3 says no. The argument for yes is
   that grants and the ledger still function and it makes the tool usable without
   sealing; the argument for no is that a permission system which can be trivially
   walked around teaches users it is optional.
2. **One project or many?** `.env` holds a single `PROMPTSHIELD_PROJECT_ID` and
   `/config` returns one. Sealing a second project today evicts the first.
3. **Whose `.git` is the source of truth after a session?** The agent's writes arrive
   as manifest entries, not commits. Unseal produces a dirty working tree the human
   then reviews and commits. That is probably right, but it should be stated.
4. **Does the ledger distinguish a write from a read?** Costs a doc A amendment and
   scarce WASM budget. Deferrable, but not silently.
