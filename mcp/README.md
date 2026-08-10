# PromptShield MCP server

The door an AI agent knocks on. Exposes two tools and nothing else:

| Tool | Behaviour |
|---|---|
| `list_accessible_files` | Only files currently granted. The rest of the tree stays invisible. |
| `read_file` | One file, checked against the contract on every call. |

## What it deliberately does not have

- **No `MASTER_KEY`.** It receives plaintext from the gatekeeper over HTTP and never
  possesses a decryption key. This is why revocation actually works — there is nothing
  cached that could outlive a grant.
- **No manifest, no ciphertext, no filesystem access to the project.**

It holds exactly one secret: the agent's wallet key, used only to sign a login nonce.
That wallet never sends a transaction, so it needs no gas.

## Running it

Two processes. The gatekeeper must be up first.

```bash
# terminal 1 — holds MASTER_KEY, talks to the chain
cd gatekeeper && npm run serve

# terminal 2 — create + register the demo project (deletes the plaintext afterwards)
cd gatekeeper && npm run seed
```

Then in Claude Code, `.mcp.json` at the repo root already registers the server — restart
Claude Code and the two tools appear. Ask it to read something:

> read src/auth/login.ts from the promptshield project

It will be denied, because nothing is granted yet.

```bash
cd gatekeeper && npm run grant           # src/auth for 10 minutes
cd gatekeeper && npm run grant -- src/billing 30
cd gatekeeper && npm run revoke
```

Ask again after granting and it reads. Ask for `.env` and it is refused even though the
grant is live — that is file-level scoping, and it is the point of the project.

## Verifying it end to end

```bash
cd mcp && npm run e2e
```

Spawns the server over stdio and speaks real MCP, exercising all four demo beats.
Grants are issued out-of-band between steps, so the agent is never told anything
changed — it simply asks again and gets a different answer.

## Config

Read from the repo-root `.env`:

| Variable | Purpose |
|---|---|
| `PROMPTSHIELD_AGENT_KEY` / `DEMO_AGENT_PRIVATE_KEY` | agent wallet identity |
| `PROMPTSHIELD_PROJECT_ID` | default project (set by `npm run seed`) |
| `GATEKEEPER_URL` | defaults to `http://localhost:8787` |

## One implementation note

`stdout` is the MCP transport. Anything printed there corrupts the protocol, so all
logging goes to `stderr`.
