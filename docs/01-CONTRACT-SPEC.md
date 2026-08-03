# Document A — Contract Spec

**Status:** 🔒 FROZEN. Changes must be announced to everyone, not made silently.

Target: Arbitrum Stylus (Rust → WASM), Arbitrum Sepolia.
Stylus contracts are ABI-compatible with Solidity, so the TypeScript side consumes
`cargo stylus export-abi` output through viem unchanged.

---

## Types

| Concept | Type | Notes |
|---|---|---|
| `projectId` | `FixedBytes<32>` | computed client-side, see D1 |
| `grantId` | `FixedBytes<32>` | returned by `grant_permission` |
| `fileId` | `FixedBytes<32>` | `keccak256(secretSalt ++ relativePath)` |
| `agent` | `Address` | the AI's wallet |
| `expiresAt` | `U64` | unix seconds, compared to `block.timestamp` |
| `manifestCID` | `String` | IPFS CID of the **encrypted** manifest |

---

## Storage

```
projects:     projectId -> Project { owner, manifestCID, gatekeeper, createdAt }
grants:       grantId   -> Grant { projectId, agent, expiresAt, revoked }
grantFiles:   grantId   -> fileId -> bool
activeGrant:  projectId -> agent -> grantId
```

**Verified against stylus-sdk 0.10.7:** `sol_storage!` accepts Solidity syntax
directly, including nested mappings and structs stored in mappings. All four
declarations above compile as written:

```rust
sol_storage! {
    #[entrypoint]
    pub struct PolicyRegistry {
        mapping(bytes32 => Project) projects;
        mapping(bytes32 => Grant) grants;
        mapping(bytes32 => mapping(bytes32 => bool)) grant_files;
        mapping(bytes32 => mapping(address => bytes32)) active_grant;
    }
    pub struct Grant { bytes32 project_id; address agent; uint64 expires_at; bool revoked; }
}
```

---

## Functions

### `register_project(project_id, manifest_cid, gatekeeper)`
Caller becomes owner. Reverts if `project_id` already exists.
`gatekeeper` is the only address permitted to write audit logs for this project (see D4).

### `update_manifest(project_id, new_cid)`
Owner only. Needed whenever files change.

### `grant_permission(project_id, agent, file_ids: Vec<FixedBytes<32>>, expires_at) -> grant_id`
Owner only.

Reverts if: project doesn't exist · caller isn't owner · `agent` is zero address ·
`expires_at <= block.timestamp` · `file_ids` is empty.

Sets `activeGrant[project][agent] = grantId`. If a previous grant existed, it is
revoked first (see D2).

`grantId = keccak256(projectId ++ agent ++ block.timestamp)`

### `revoke_permission(grant_id)`
Owner only. Sets `revoked = true`. **Never deletes** — deletion would orphan the
audit trail this grant belongs to.

Already-revoked is a **no-op, not a revert**. Idempotent revoke is friendlier to a
UI that may double-submit.

### `verify_permission(grant_id, file_id) -> bool` — **VIEW**
Returns `true` only if all four hold:
1. grant exists
2. `!revoked`
3. `block.timestamp <= expiresAt`
4. `grantFiles[grantId][fileId] == true`

**Must be a view function.** This is the hot path — every file read hits it. View
calls cost no gas and return in well under a second. If this cost gas or waited for
a block, every AI read would stall and the product would feel broken.

### `get_active_grant(project_id, agent) -> grant_id` — **VIEW**
Returns zero bytes if none. The gatekeeper calls this before `verify_permission`.

### `request_access(project_id, agent, file_id) -> bool`
The audit-log write. Callable **only by the project's registered gatekeeper** (D4).

Takes no `grant_id` and no `allowed` flag. It looks up the active grant itself and
recomputes the verdict with the same logic as `verify_permission`, then emits that
(D3). The gatekeeper does not get to decide what the log says.

Emits `AccessRequested`. Returns the verdict.

> **Why `project_id + agent` rather than `grant_id`:** the most important denial in
> the demo — an agent with *no grant at all* — has no grant ID to pass. A
> `grant_id`-shaped signature simply cannot express "this agent was refused because
> nothing was ever granted to it," so that event would be missing from the audit
> trail. Looking the grant up inside the contract handles a zero result naturally,
> and lets the gatekeeper check be `projects[project_id].gatekeeper`.

---

## Events

```
ProjectRegistered(projectId indexed, owner indexed, manifestCID)
ManifestUpdated(projectId indexed, newCID)
PermissionGranted(grantId indexed, projectId indexed, agent indexed, expiresAt, fileCount)
PermissionRevoked(grantId indexed, projectId indexed, revokedAt)
AccessRequested(projectId indexed, agent indexed, grantId, fileId, allowed, timestamp)
```

Index `agent` and `projectId` so the dashboard can filter cheaply.

**`AccessRequested` logs denials too.** A log that records only successes is not a
security audit.

---

## Errors

| Error | Raised by |
|---|---|
| `ProjectExists` | `register_project` |
| `ProjectNotFound` | most functions |
| `NotOwner` | grant / revoke / update |
| `NotGatekeeper` | `request_access` |
| `GrantNotFound` | `revoke_permission` |
| `InvalidAgent` | zero address |
| `InvalidExpiry` | expiry in the past |
| `EmptyFileList` | `grant_permission` |

---

## Decisions (settled — rationale kept for the write-up)

### D1 — Where does `projectId` come from? → **client-side hash**
Computed as `keccak256(ownerAddress ++ projectName)`.
No contract-side counter, no extra read before registering, and it's deterministic
so the frontend can derive it without a round trip.
*Alternative:* a contract-incremented counter. Simpler to reason about, but costs a
storage slot and an extra read.

### D2 — One active grant per (project, agent), or many? → **exactly one**
Granting again auto-revokes the previous grant. Keeps `get_active_grant` a single
lookup and makes the UI obvious — one row per agent, one expiry, one revoke button.

Multiple *agents* are unaffected — grants are keyed by (project, agent), so Claude
Code and Cursor each hold their own.

**The single cost:** all files in a grant share one expiry. "auth/ for 10 minutes,
billing/ for an hour" is not expressible. Roadmap.

> ### ⚠️ UI RULE THIS IMPOSES
> **The grant screen must always submit the complete current file selection**, not
> just newly-ticked boxes. Since a new grant replaces the old one, sending a partial
> selection silently revokes everything the user didn't re-tick. Build it the other
> way and this becomes a confusing bug that looks like the contract is broken.

*Rejected alternative — multiple concurrent grants.* Three costs, any one of which
is disqualifying at this timeline: the gatekeeper must loop over grants on every
file read (several chain reads on the hot path); the audit log becomes ambiguous
when two grants cover the same file ("which one authorized this?"); and revoke stops
meaning what its label says, since another grant may still permit the same file. A
revoke button that doesn't clearly revoke is worse than a missing feature —
especially one you press on stage.

### D3 — Does the contract recompute the verdict, or trust the gatekeeper? → **recompute**
If `request_access` accepted an
`allowed` boolean from the caller, your audit log would be exactly as trustworthy as
the gatekeeper — which defeats the point of putting it on-chain. The contract
already holds every fact needed, so recomputing is nearly free.
*Known edge case:* the gatekeeper checks at time T, the log transaction lands at
T+2s. A grant expiring in that window logs `false` for a read that was legitimately
allowed. Rare, cosmetic, and worth the far stronger guarantee.

### D4 — Who is allowed to write audit logs? → **the registered gatekeeper only**
Each project registers one `gatekeeper` address; only it can
call `request_access` for that project. Without this, anyone can spam your audit
trail with fabricated entries and the log becomes worthless.
*Cost:* one extra field at registration, and a `set_gatekeeper` function if it ever
needs rotating.

---

## Deliberately NOT in v1

- **Merkle-root file scoping** — correct optimization, but forces proof generation
  and verification on both sides. Storing file IDs directly is fine at Arbitrum gas
  prices and demo scale. Roadmap.
- **`maxUses` on a grant** — nice, not necessary. Add only if Day 5 runs early.
- **Multiple gatekeepers per project** — roadmap.
- **Grant delegation / sub-grants** — out of scope.
