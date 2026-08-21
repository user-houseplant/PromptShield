# Deploy runbook

Two services go online, not one.

| What | Where | Why there |
|---|---|---|
| `web/` dashboard | Vercel | Static export, 266 kB, no server needed |
| `gatekeeper/` | Railway | Long-lived process with a disk — see below |
| PolicyRegistry contract | Arbitrum Sepolia | Already deployed at `0x69e81B44…e363` |
| `mcp/` | the demo laptop | Speaks stdio to Claude Code; never deployed |

## Why the gatekeeper cannot be serverless

Three independent reasons, any one of which is enough:

1. `SessionStore` and `RequestQueue` hold state in memory. Separate function
    invocations do not share it, so every authenticated call would 401.
2. `awaitVerdict` holds a request open for `REQUEST_WAIT_SECONDS` (50s) while a human
    decides. That is a long poll, not a request/response.
3. Encrypted blobs live on disk in `IPFS_CACHE_DIR`. A serverless filesystem is
    ephemeral and per-invocation.

Use a container with a persistent volume. The `Dockerfile` at the repo root does this.

## Order matters

`web/next.config.mjs` inlines `NEXT_PUBLIC_GATEKEEPER_URL` at **build** time. The
gatekeeper must have its public URL before you build the frontend. Deploy the
gatekeeper first, always.

---

## Part 1 — Gatekeeper on Railway

The build context is the **repo root**, not `gatekeeper/`. `server.ts` imports
`../../chain/src/audit.js`, so `chain/src` must be in the image. Do not set a
service root directory.

1. Push this branch to GitHub.
2. Railway → **New Project** → **Deploy from GitHub repo** → pick the repo and branch.
   Railway detects the root `Dockerfile` automatically.
3. **Add a volume** before the first successful boot: mount path `/data`.
   Without it, every redeploy wipes the encrypted blobs and the project is unreadable.
4. Paste the environment variables (Railway → Variables → Raw Editor). Two must differ
   from your local `.env`:
   - `IPFS_CACHE_DIR=/data/store` — local `.env` uses a relative path that is not on
     the volume.
   - `PROMPTSHIELD_PROJECT_ID` — leave it out for now; step 6 produces the real value.
5. Deploy. Confirm `GET /health` returns `{"ok":true,...}`.
   Do **not** set `GATEKEEPER_PORT`; Railway injects `PORT` and the server prefers it.
6. **Seed on the host.** The blobs in your laptop's `.cache/store` are gitignored and
   do not travel. In Railway's shell:

   ```bash
   cd /app/gatekeeper && npm run seed
   ```

   This mints a new project, encrypts the demo repo into `/data/store`, and registers
   it on-chain — spending Sepolia gas from `DEPLOYER_PRIVATE_KEY`. Copy the printed
   `project 0x…` value.
7. Set `PROMPTSHIELD_PROJECT_ID` to that value and redeploy. The gatekeeper reads it
   once at startup, so a restart is required — the same trap `docs/DEMO.md` warns about.
8. Confirm `GET /config` returns the new `projectId`. Note the public URL.

## Part 2 — Dashboard on Vercel

1. Vercel → **Add New Project** → import the repo.
2. Set **Root Directory** to `web`.
3. Environment variables:

   ```
   NEXT_PUBLIC_GATEKEEPER_URL=https://<your-railway-url>
   NEXT_PUBLIC_POLICY_REGISTRY_ADDRESS=0x69e81b44cf74708d75bd20d6495eae8b76fee363
   ```

   No trailing slash on the gatekeeper URL, and it must be `https` — an `https` page
   calling `http` is blocked as mixed content, and the dashboard shows only its error
   banner.
4. Deploy. That URL is the live link.

## Verifying

Open the dashboard. It should show the project name and file list *before* you connect
a wallet — that proves `/config` is reachable across origins. Then connect the
**deployer** wallet and click **Unlock file list**.

If the page loads but shows "No project registered yet", the gatekeeper is up but
`PROMPTSHIELD_PROJECT_ID` is unset or stale — redo steps 6 and 7.

## What is exposed

The gatekeeper holds `MASTER_KEY`, which decrypts every file, and a funded
`RELAYER_PRIVATE_KEY`. It serves `access-control-allow-origin: *`. Reads still require
a wallet signature and an on-chain grant, so the door is real — but this is an
internet-facing service holding the key to the room. Keep it to testnet keys, and
rotate `MASTER_KEY` and re-seed if the deployment is ever torn down publicly.

## Pointing the demo agent at production

`.mcp.json` and the MCP server read `GATEKEEPER_URL` from `.env`. To run the Claude
Code demo against the deployed gatekeeper rather than localhost, set:

```
GATEKEEPER_URL=https://<your-railway-url>
```

The agent's own wallet signature is unchanged; only the address it calls moves.
