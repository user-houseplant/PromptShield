# Document B — Manifest & Encryption Spec

**Status:** 🔒 FROZEN. Changes must be announced to everyone, not made silently.

The manifest is the map from human file paths to encrypted blobs. It is itself
encrypted and stored on IPFS; only its CID goes on-chain.

---

## Why the manifest is encrypted

If it were plaintext, your entire directory structure would be public — every
filename, every path. For a project about protecting proprietary code, a world-
readable listing of `src/billing/stripe-secrets-handler.ts` is a contradiction a
judge will spot.

---

## Keys — nothing is ever stored

One `MASTER_KEY` (32 bytes, gatekeeper env). Every other key is *derived*, so there
is no key vault, no key table, no rotation logic to build.

```
manifestKey = HKDF-SHA256(MASTER_KEY, projectId ++ "manifest")
fileKey     = HKDF-SHA256(MASTER_KEY, projectId ++ fileId)
```

Cipher: **AES-256-GCM**, 12-byte random IV per blob, 16-byte auth tag.
GCM is authenticated — decryption *fails* on tampered data rather than returning
garbage. Never swap this for AES-CBC.

---

## `fileId` — the salt is load-bearing

```
fileId = keccak256(projectSalt ++ relativePath)
```

`projectSalt` is 32 random bytes generated once per project and stored **inside the
encrypted manifest**.

**Why a salt and not just `hash(projectId ++ path)`:** file IDs appear on-chain in
`PermissionGranted` events and in contract storage — they are public no matter how
well the manifest is encrypted. Paths are guessable, so without a salt anyone could
hash `.env`, `src/index.ts`, and a few thousand other common paths, compare against
your chain data, and learn real filenames from your private repo. With a secret
salt, the on-chain IDs are meaningless to everyone but the owner.

> ### ⚠️ The salt must never be regenerated
> `fileId` is what grants point at. Regenerate the salt and every existing grant
> silently stops matching any file. Persist it with the project, forever.

**Hash the path, not the contents.** Content hashing means editing a granted file
changes its ID and voids its permission with no explainable error.

---

## Blob envelope

Every encrypted object on IPFS — files and the manifest alike — uses this envelope:

```json
{
  "v": 1,
  "alg": "AES-256-GCM",
  "iv": "<base64, 12 bytes>",
  "tag": "<base64, 16 bytes>",
  "ct": "<base64 ciphertext>"
}
```

JSON + base64 costs ~33% size overhead. Accepted deliberately: it is trivially
debuggable, and at demo scale the bytes are irrelevant.

---

## Manifest structure (the decrypted plaintext)

```json
{
  "v": 1,
  "projectId": "0x7f3a…",
  "projectName": "demo-app",
  "owner": "0xF2DB7…",
  "projectSalt": "<base64, 32 bytes>",
  "createdAt": 1754179200,
  "updatedAt": 1754179200,
  "files": [
    {
      "path": "src/auth/login.ts",
      "fileId": "0x9c21…",
      "cid": "bafybeigd…",
      "size": 2048,
      "sha256": "<hex of the ciphertext blob>"
    }
  ]
}
```

Notes:

- `path` is repo-relative, forward slashes, no leading `./`. Normalize on ingest —
  `src/a.ts` and `./src/a.ts` must never produce two different `fileId`s.
- `iv` and `tag` live in each blob's envelope, not here. The manifest stays a pure
  index.
- `sha256` is of the **ciphertext**, and is what you check after fetching from IPFS
  to prove nothing was swapped.

---

## The gatekeeper never recomputes `fileId` at request time

It decrypts the manifest once, caches it, and looks the path up directly. The salt
only matters when the manifest is *built*. This keeps the hot path to one map lookup.

---

## Updating a project

1. Re-encrypt changed files, upload, get new CIDs
2. Rebuild the manifest — **same `projectSalt`**
3. Encrypt, upload, call `update_manifest(projectId, newCID)`

Because `fileId` derives from path + salt, and neither changed, **existing grants
keep working across updates.** That is the entire reason for hashing paths.

---

## What gets included

Walk the directory, skip `.git/`, `node_modules/`, build output, and anything over
~1 MB.

> ### ⚠️ Do NOT filter by `.gitignore`
> `.gitignore` excludes `.env` — and `.env` is the single most important file in your
> demo. The money shot is the AI holding a valid, unexpired grant and *still* being
> denied `.env`. Filter by an explicit skip-list instead.

---

## Storage backends

Both implement `put(bytes) -> cid` / `get(cid) -> bytes`:

| Backend | `cid` is | Use |
|---|---|---|
| `local` | sha256 hex of the bytes | development, and wifi insurance during the demo |
| `ipfs` | real IPFS CID via Pinata | submission, judging |

Selected by env var. Build `local` first — it needs no accounts and no network, so
the whole pipeline can be working before Pinata is ever wired in.

`ipfs` mode writes through a local disk cache: fetch once, never fetch again. Public
gateways are slow and moody, and you do not want that in front of judges.

---

## Test cases that must pass

- [ ] Round trip: encrypt → upload → fetch → decrypt → bytes identical
- [ ] Tampered ciphertext **throws**, never returns garbage
- [ ] Wrong key throws
- [ ] `./src/a.ts` and `src/a.ts` yield the same `fileId`
- [ ] Same path + same salt yields the same `fileId` across runs
- [ ] Different salts yield different `fileId`s
- [ ] Manifest round-trips through encryption
- [ ] Fetched blob whose `sha256` mismatches is rejected
