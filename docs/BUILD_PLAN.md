# PromptShield — Build Plan

**Stack decision (locked):** Smart contract in **Rust / Arbitrum Stylus**. Everything
else — gatekeeper, MCP server, frontend — in **TypeScript**.

**Timeline:** 9 days. Organized by component, not by person.

---

## 0. Prerequisites

- [x] Arbitrum Sepolia ETH in deployer wallet
- [x] Second wallet for relayer, funded (~0.003 ETH from deployer)
- [ ] Pinata account → `PINATA_JWT`
- [ ] Etherscan/Arbiscan API key → `ARBISCAN_API_KEY`
- [ ] WalletConnect project ID → `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`
- [ ] Alchemy Arbitrum Sepolia RPC → `ARB_SEPOLIA_RPC_URL`
- [x] `git add flake.nix && nix develop` works
- [x] `cargo stylus --version` runs (`nix develop .#stylus`)
- [x] `wasm32-unknown-unknown` target present
- [x] Repo scaffold
- [x] `.env` filled from `.env.example`

> Deployer and relayer MUST be separate wallets. Shared nonces race and silently
> drop audit-log transactions — a hole in the exact guarantee this project claims.

---

## 1. Frozen interfaces — Day 1

Everything else is built against these. Nothing here is code.

- [x] Contract function list + storage layout, written down
- [x] Manifest JSON schema with a filled-in example
- [x] The 8-step request flow, as prose
- [x] Decide `fileId = keccak256(secretSalt ++ relativePath)`
- [x] Decide denial message wording (it appears on screen during the demo)
- [x] Commit all three to `docs/`
- [ ] Everyone has read all three

**Two decisions that are hard to reverse later:**

1. **Hash the path, not the contents.** Content hashing means editing a granted file
   silently voids its permission, with no explainable error.
2. **The agent never receives a decryption key** — only plaintext, one file, one
   request. This is what makes revocation genuinely enforced rather than theatre.

---

## 2. Smart contract — Rust / Stylus

### Learning (front-load it)
- [ ] Rust: ownership, `Result`, `Option`, traits — enough to read SDK docs
- [ ] Read `stylus-sdk` docs **for the version pinned by cargo-stylus 0.10.7**
      (macros changed across versions; older tutorials will mislead you)
- [ ] `cargo stylus new` a throwaway, deploy the counter example end to end
      **before** writing your own contract

### Setup
- [x] `cargo stylus new contracts/policy-registry`
- [x] `cargo stylus check` passes on the template
- [x] Superseded: the real contract deployed and is callable

### Storage layout
- [x] `projects`: projectId → { owner, manifestCID, createdAt }
- [x] `grants`: grantId → { projectId, agent, expiresAt, revoked }
- [x] `grantFiles`: grantId → fileId → bool (nested `StorageMap`)
- [x] `activeGrant`: (projectId, agent) → grantId

> Verified on stylus-sdk 0.10.7: `sol_storage!` takes Solidity syntax directly,
> nested mappings and structs-in-mappings included. No manual `StorageMap` nesting.

### Functions
- [x] `register_project(project_id, manifest_cid)`
- [x] `grant_permission(project_id, agent, file_ids[], expires_at) -> grant_id`
- [x] `revoke_permission(grant_id)`
- [x] `verify_permission(grant_id, file_id) -> bool` — **view, no writes**
- [x] `get_active_grant(project_id, agent) -> grant_id`
- [x] `request_access(grant_id, file_id, allowed)` — audit write
- [x] `update_manifest(project_id, new_cid)`

> `verify_permission` is the hot path — every file read hits it. It must be a view
> call so it is free and returns in well under a second. Free reads, paid writes.

### Access control & validation
- [x] Only project owner can grant / revoke / update manifest
- [x] Reject `expires_at` in the past
- [x] Reject zero address as agent
- [x] Reject grant on nonexistent project
- [x] Revoke sets a flag, never deletes (preserves the audit chain)
- [x] Double-revoke is a no-op, not an error

### Events
- [x] Define with `sol!`, emit via `self.vm().log()` (no `evm` module in 0.10.7)
- [x] `ProjectRegistered`, `PermissionGranted`, `PermissionRevoked`, `AccessRequested`
- [x] Index `agent` and `projectId` so the frontend can filter cheaply
- [x] `AccessRequested` logs **denials too** — a log of only successes is not an audit

### Testing
- [ ] Happy-path unit tests
- [ ] **Deny tests, written first:** expired · revoked · wrong agent · file not in
      scope · non-owner grant · nonexistent grant
- [ ] Integration test against a local Nitro devnode in Docker

> The deny tests *are* your security argument. Screenshot them passing for the deck.

### Deploy
- [x] `cargo stylus check` clean
- [x] WASM size 19.9 KB of ~24 KB — TIGHT, see Cargo.toml opt-level notes
- [x] `cargo stylus deploy --no-verify` to Arbitrum Sepolia
- [x] `cargo stylus export-abi` → `chain/src/abi.ts`
- [ ] Attempt `cargo stylus verify`; if tooling fails, publish source + deploy tx
      hash in the README instead. Do not burn a day on this.
- [x] Record address in `.env` as `POLICY_REGISTRY_ADDRESS`

---

## 3. Chain client — TypeScript

- [x] viem configured for Arbitrum Sepolia
- [x] Import ABI from `cargo stylus export-abi` (Stylus is ABI-compatible; viem
      works unchanged)
- [ ] `getActiveGrant(projectId, agent)`
- [ ] `verifyPermission(grantId, fileId)` — view call, fast path
- [x] `AuditLogger.log()` — fire-and-forget, never blocks
- [x] Manual nonce management for the relayer wallet
- [x] Retry + queue for failed audit writes (incl. mined-but-reverted)
- [ ] `generateNonce()` / `verifyAgentSignature()`
- [x] `computeFileId(salt, path)` — must match the contract's hashing **exactly**
- [ ] `getAccessLogs(projectId, fromBlock)`
- [ ] Exported as a typed package, imported by gatekeeper and frontend

---

## 4. Encryption

- [x] AES-256-GCM, unique IV per file
- [x] Key derivation `HKDF(masterKey, projectId ++ fileId)` — deterministic, so
      **zero keys are stored**
- [x] `encrypt(file) -> { ciphertext, iv, authTag }`
- [x] `decrypt()` with auth-tag verification — fail loudly on mismatch
- [x] Encrypt / decrypt the manifest itself
- [x] Generate and store the per-project secret salt
- [x] Test: tampered ciphertext throws (17 tests, `npm test` in gatekeeper/)

---

## 5. Storage

- [x] Interface: `put(bytes) -> cid`, `get(cid) -> bytes`
- [x] **Local implementation first** — disk folder, CID = sha256
- [~] IPFS implementation via Pinata — written, untested (needs PINATA_JWT)
- [x] Local disk cache in front of IPFS (write-through)
- [x] Env switch to select backend (`STORAGE_BACKEND`)
- [x] Verify fetched bytes match the CID (tamper check)
- [ ] Graceful failure when the gateway is down

> Storage is deliberately pluggable. Public IPFS is unusable for enterprises
> (permanent, undeletable, GDPR-incompatible). Local/private/S3 backends are the
> answer there — the permission layer is identical.

---

## 6. Gatekeeper service

### Project ingestion
- [x] Walk a directory using an explicit skip-list (`.git/`, `node_modules/`, build
      output) — **NOT `.gitignore`**, which would exclude `.env`, the demo's key file
- [x] Encrypt each file, upload, build manifest
- [x] Encrypt + upload the manifest
- [x] Call `register_project` with the manifest CID

### Auth
- [x] `POST /auth/nonce` → nonce for an address
- [x] `POST /auth/verify` → verify signature, issue session token
- [x] Session store with TTL
- [x] Nonce single-use + expiry (replay protection)

### Access
- [x] `GET /file` — the full 8-step flow
- [x] `GET /files` — lists only granted files
- [x] Readable denial messages including grant ID
- [x] Async audit logging on **both** allow and deny
- [x] Never returns a key — only plaintext

### Dashboard API
- [ ] `POST /upload`
- [ ] `GET /projects`, `GET /grants`
- [ ] `GET /audit` — event feed
- [x] CORS for the frontend

---

## 7. MCP server

- [x] Scaffold with the TypeScript MCP SDK (v1.30.0)
- [x] Tool: `list_accessible_files(projectId)` — shows only granted files
- [x] Tool: `read_file(projectId, path)`
- [x] Agent wallet identity in config; signs the auth nonce
- [x] Session caching + re-auth on 401
- [x] Denials returned as readable text, not exceptions
- [x] Claude Code config: `.mcp.json` + `mcp/README.md`
- [x] Driven live by Claude Code via `.mcp.json` — allow, deny, and post-revoke deny all confirmed on-chain
- [x] Verified: seed deletes plaintext; blobs are the only copy

---

## 8. Frontend

- [x] Next.js 15 + Tailwind v4 + wagmi (injected connector; RainbowKit deferred — needs WalletConnect id)
- [x] Wallet connect
- [ ] Landing page — one clear statement of the problem
- [ ] Upload / project registration UI
- [x] File tree with per-file checkboxes, grouped by directory
- [x] Grant form: agent address + expiry picker
- [x] Active grant with live countdown
- [x] Revoke button — prominent, you will click it on stage
- [x] **Live audit ledger — the hero element, denials stamped in red**
- [x] Block explorer link on every row
- [x] Transaction pending / success / error states
- [ ] Built against mock data from day one — never blocked on backend

---

## 9. Demo

- [x] Seed repo: `src/auth/`, a juicy `.env`, a `billing/` folder
- [x] Seed script (`npm run seed`) + grant/revoke controls
- [ ] Demo script written beat by beat
- [ ] Rehearsed three times, timed
- [ ] **Backup video recorded**
- [ ] Local-storage fallback tested (wifi insurance)
- [ ] Reset script for a clean re-run

### The demo beats
1. Dashboard: repo encrypted, zero grants
2. AI asks for the auth module → **denied**, appears on-chain
3. Grant `src/auth/*` for 10 minutes → AI reads it, logged with explorer link
4. AI asks for `.env` → **denied**, despite an active grant ← *the money shot*
5. Revoke → AI retries a file it just read → denied

---

## 10. Submission

- [ ] README: problem, architecture diagram, honest trust model
- [ ] Contract address + explorer link
- [ ] Setup instructions a stranger can follow
- [ ] Deck: problem → demo → architecture → limitations → roadmap
- [ ] Roadmap: pluggable enterprise storage · Lit Protocol threshold keys ·
      Merkle-root scoping
- [ ] Frontend deployed publicly

---

## Trust model — state this before a judge states it for you

**Guarantees**
- **Ingress control** — what may *enter* an agent's context, per file, per agent, per time window
- **Non-repudiable audit** — every request, allowed or denied
- **Unilateral revocation** — no vendor cooperation required

**Does not guarantee** — once plaintext is in a model's context, no contract can
retract it.

> **You control the door, not the room.**

---

## Stylus risk register

| Risk | Symptom | Response |
|---|---|---|
| SDK docs vs. tutorial mismatch | Tutorial macros don't compile | Trust docs for the pinned version only |
| WASM size limit | `cargo stylus check` fails on size | Simplify storage, drop string fields |
| Verification tooling gaps | `cargo stylus verify` errors | Publish source + tx hash, move on |
| Rust learning curve | Still fighting borrowck on Day 4 | Keep the contract dumb — no generics, no traits |

---

## Hard checkpoints

| When | Must be true | If not |
|---|---|---|
| End of Day 3 | Deployed Stylus contract returns true/false to a TS script | Simplify the contract; stop adding to it |
| End of Day 3 | Vertical slice: one file, one grant, one allow, one deny | Drop IPFS, use local storage |
| End of Day 6 | MCP works inside Claude Code | Demo from CLI + dashboard instead |

**Change one thing at a time.** Adding encryption, chain, and IPFS in one sitting
gives you three suspects and no way to tell which broke. One swap, run it, commit.
