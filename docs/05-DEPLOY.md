# Deploy runbook

Two services go online, not one.

| What | Where | Why there |
|---|---|---|
| `web/` dashboard | Render (static site) | Static export, 266 kB, no server needed |
| `gatekeeper/` | Render (web service) | Long-lived process — see below |
| PolicyRegistry contract | Arbitrum Sepolia | Already deployed at `0x69e81B44…e363` |
| `mcp/` | the demo laptop | Speaks stdio to Claude Code; never deployed |

**Not Railway.** `*.up.railway.app` is blocked on Jio, so an Indian visitor on that
network cannot reach the gatekeeper and the dashboard shows only its error banner.
`fly.toml` is kept in the repo as an alternative if Render ever becomes a problem.

## Why the gatekeeper cannot be serverless

Three independent reasons, any one of which is enough:

1. `SessionStore` and `RequestQueue` hold state in memory. Login is two HTTP calls —
   `/auth/nonce` then `/auth/verify` — and on separate serverless invocations the
   second cannot see the nonce the first stored. Login fails intermittently.
2. `awaitVerdict` holds a request open for `REQUEST_WAIT_SECONDS` (50s) while a human
   decides. That is a long poll, not a request/response.
3. `RequestQueue.waiters` holds live callback functions used to wake the parked
   request. Functions are not serializable, so the approval and the waiting read must
   be in the same process.

A container works. The `Dockerfile` at the repo root builds one.

## Order matters

`web/next.config.mjs` inlines `NEXT_PUBLIC_GATEKEEPER_URL` at **build** time. The
gatekeeper must have its public URL before you build the frontend. Deploy the
gatekeeper first, always.

---

## Part 1 — Gatekeeper on Render

`render.yaml` is a blueprint: it declares the service, the plan, the health check and
every non-secret variable, so the dashboard only asks for the seven secrets.

The build context is the **repo root**, not `gatekeeper/`. `server.ts` imports
`../../chain/src/audit.js`, so `chain/src` must be in the image.

### Storage is IPFS here, not local disk

Render's free instances have **no persistent disk** and spin down after ~15 minutes
idle. With `STORAGE_BACKEND=local` the encrypted blobs would be wiped on the first
spin-down while the manifest CID still sits on-chain pointing at nothing — every file
read would then fail. So free-tier Render must use `STORAGE_BACKEND=ipfs`.

Use the **dedicated** Pinata gateway, not the shared one. Measured: the shared
`gateway.pinata.cloud` returns 404 for our pins and public gateways time out after
~29s, while the dedicated gateway serves them in about a second.

### Steps

1. Render → **New** → **Blueprint** → connect the repo. It reads `render.yaml`.
2. When prompted, set the seven secrets:

   ```
   PINATA_JWT              from Pinata, needs the legacy pinFileToIPFS permission
   MASTER_KEY
   RELAYER_PRIVATE_KEY
   DEPLOYER_PRIVATE_KEY
   DEMO_AGENT_PRIVATE_KEY
   DEMO_AGENT_ADDRESS
   PROMPTSHIELD_PROJECT_ID  the value printed by `npm run seed` — see below
   ```

   Do **not** set `GATEKEEPER_PORT`; Render injects `PORT` and the server prefers it.

3. Deploy, then confirm health:

   ```bash
   curl https://<your-service>.onrender.com/health
   curl https://<your-service>.onrender.com/config
   ```

### Seeding is done locally, not on the host

This is the payoff of using IPFS. With local storage the blobs lived on the host's
disk, so seeding had to happen there. On IPFS they live at Pinata, so **any**
gatekeeper holding the same `MASTER_KEY` can read them. Render never needs a shell.

Run this on your own machine:

```bash
cd gatekeeper
STORAGE_BACKEND=ipfs \
IPFS_GATEWAY_URL=https://<your-gateway>.mypinata.cloud/ipfs/ \
PINATA_JWT=... \
npm run seed
```

It mints a new project, encrypts the demo repo, uploads the blobs to Pinata, registers
the project on-chain (spending Sepolia gas from `DEPLOYER_PRIVATE_KEY`), and writes
`PROMPTSHIELD_PROJECT_ID` into your local `.env`. Copy that value into Render's
environment, then redeploy — the gatekeeper reads it once at startup, the same trap
`docs/DEMO.md` warns about.

## Part 2 — Dashboard on Render

The dashboard is a **static site**, not a web service. `web/next.config.mjs` sets
`output: 'export'`, so the whole app prerenders to HTML and there is nothing to run.

Two consequences worth knowing:

- Static sites **never spin down**, so the UI loads instantly even while the
  gatekeeper is still waking up.
- Keeping both on Render means one domain to verify against a restrictive network,
  which is what cost us Railway in the first place.

`render.yaml` declares this service too, so the same blueprint creates it:

```yaml
  - type: web
    name: promptshield-web
    runtime: static
    buildCommand: cd web && npm install && npm run build
    staticPublishPath: web/out
```

`NEXT_PUBLIC_GATEKEEPER_URL` is inlined at **build** time — no trailing slash, and it
must be `https`, since an `https` page calling `http` is blocked as mixed content and
the dashboard would show only its error banner. Changing it requires a redeploy, not
just a restart.

`PROMPTSHIELD_PROJECT_ID` is deliberately **not** set here: the dashboard reads it
from the gatekeeper's `/config` at runtime, so re-seeding never needs a frontend
rebuild.

That static site's URL is the live link.

### If the page renders blank

Symptom: `index.html` loads with the right `<title>`, but nothing paints and there is
no visible error.

Cause: Render reuses the build directory between deploys and Next.js does not clear
`out/` itself. A rebuild writes a fresh `index.html` referencing chunk hashes that the
incremental build never re-emitted, so those chunks 404 and React never mounts.
Typically triggered by deploying once, setting the env vars, then redeploying.

Diagnose by listing the scripts `index.html` asks for and checking each one:

```bash
BASE=https://<your-site>.onrender.com
curl -s "$BASE/" -o /tmp/live.html
for p in $(grep -o 'src="[^"]*\.js"' /tmp/live.html | sed 's/src="//;s/"//'); do
  printf "%-60s " "$p"; curl -s -o /dev/null -w "%{http_code}\n" "$BASE$p"
done
```

Any 404 confirms it — a missing `app/layout-*.js` in particular guarantees a blank
page. Fix with the `rm -rf .next out` in the build command above, plus
**Settings → Clear build cache & deploy**. A plain redeploy reuses the bad cache.

### If you prefer Vercel

It works identically — import the repo, set **Root Directory** to `web`, and add the
same two `NEXT_PUBLIC_*` variables. The app is fully static, so none of Vercel's
Next.js-specific features (SSR, ISR, image optimization) are in play either way.

## Verifying

Open the dashboard. It should show the project name and file list *before* you connect
a wallet — that proves `/config` is reachable across origins. Then connect the
**deployer** wallet and click **Unlock file list**.

If the page loads but shows "No project registered yet", the gatekeeper is up but
`PROMPTSHIELD_PROJECT_ID` is unset or stale.

Measured cold-start behaviour on an empty cache: `/project` takes ~2.8s while the
manifest is pulled from Pinata, then ~0.8s once cached. Render's own spin-up adds
roughly 50s on top of the first request after an idle period. **Open the link a minute
before demoing** so both are warm.

## What a spin-down costs you

Sessions and pending access requests live in memory, so a spin-down clears both. If
you idle 15+ minutes mid-demo you will need to click **Unlock file list** and sign
again, and any parked access request is gone. Keep the tab active, or warm the service
before each run.

## What is exposed

The gatekeeper holds `MASTER_KEY`, which decrypts every file, and a funded
`RELAYER_PRIVATE_KEY`. It serves `access-control-allow-origin: *`. Reads still require
a wallet signature and an on-chain grant, so the door is real — but this is an
internet-facing service holding the key to the room. Keep it to testnet keys, and
rotate `MASTER_KEY` and re-seed if the deployment is ever torn down publicly.

Blobs are now on public IPFS. They are AES-GCM ciphertext and the key never leaves the
gatekeeper, so the contents are safe — but they are also **permanent and undeletable**,
which `docs/DEMO.md` correctly calls a compliance non-starter for a real company. Say
that yourself before a judge says it: storage is an interface with a local
implementation, and production would use S3 or a private node.

## Pointing the demo agent at production

`.mcp.json` and the MCP server read `GATEKEEPER_URL` from `.env`. To run the Claude
Code demo against the deployed gatekeeper rather than localhost, set:

```
GATEKEEPER_URL=https://<your-service>.onrender.com
```

The agent's own wallet signature is unchanged; only the address it calls moves.
