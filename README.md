# 🛡️ PromptShield

> **A Decentralized On-Chain Access-Control Protocol for AI Agents**

PromptShield is a security gateway that prevents AI coding assistants from freely harvesting or exposing sensitive codebase files. By enforcing file-level, time-bound access policies on the **Arbitrum** blockchain via the **Model Context Protocol (MCP)**, PromptShield ensures AI agents only see the specific files they are explicitly granted access to read.

---

## 📌 Problem Statement

Modern AI coding tools (such as Claude Code, Cursor, GitHub Copilot, and Autonomous AI Agents) typically require full read access to your local repository. This presents critical security and compliance risks:

1. **Exposing Secrets & Credentials**: AI agents routinely read `.env` files, API keys, database URLs, and private SSH keys.
2. **Proprietary Code Leakage**: Sensitive algorithm implementations, billing integrations, or financial logic are exposed to external LLM providers without granular control.
3. **No Revocation Mechanism**: Once an AI agent has scanned a local folder, there is no way to instantly revoke its access or audit what files it accessed on an immutable ledger.
4. **All-or-Nothing Access**: Developers cannot selectively share only `src/components/Header.tsx` while keeping `src/billing/stripe.ts` invisible.

---

## 💡 Solution Overview

PromptShield solves this by inserting a **cryptographic chokepoint** between AI agents and your repository:

- **Encrypted Repositories**: Source files are encrypted using AES-256-GCM. Plaintext code is never exposed on disk for unauthorized agents.
- **On-Chain Policy Registry**: Access permissions are registered on the `PolicyRegistry` smart contract deployed on **Arbitrum Sepolia**.
- **Model Context Protocol (MCP) Server**: AI agents communicate exclusively through a local MCP server exposing two tools: `list_accessible_files` and `read_file`.
- **Ephemeral Time-To-Live (TTL) Grants**: Access permissions automatically expire after a set period (e.g. 5m, 10m, 30m, 60m), and repository owners can execute instant on-chain revocations at any time.
- **Web & IDE Control Consoles**: Developers manage file permissions via a Next.js Web Dashboard or directly inside VS Code via the native **PromptShield VS Code Extension**.

---

## 🛠️ Technology Stack

| Layer | Technologies & Tools |
|---|---|
| **Smart Contracts** | Solidity, Foundry, Viem, Arbitrum Sepolia (`Chain ID 421614`) |
| **Gatekeeper Backend** | Node.js, TypeScript, Viem, AES-256-GCM, Express / HTTP |
| **MCP Integration** | `@modelcontextprotocol/sdk`, StdioServerTransport, TypeScript |
| **Frontend Web App** | Next.js 15, React 19, TailwindCSS, Wagmi, Viem, Framer Motion, Lucide Icons |
| **IDE Extension** | VS Code Extension API (`vscode`), TypeScript, Webview Sidebar |

---

## 📦 Setup & Installation Instructions

### Prerequisites
- **Node.js**: v18.0.0 or higher
- **npm**: v9.0.0 or higher
- **MetaMask / Web3 Wallet**: Configured for the **Arbitrum Sepolia** testnet

### 1. Clone the Repository
```bash
git clone https://github.com/user-houseplant/PromptShield.git
cd PromptShield
```

### 2. Install Dependencies Across Monorepo Packages
```bash
# Install root dependencies
npm install

# Install Web Frontend dependencies
cd web && npm install && cd ..

# Install Gatekeeper dependencies
cd gatekeeper && npm install && cd ..

# Install MCP Server dependencies
cd mcp && npm install && cd ..

# Install VS Code Extension dependencies
cd vscode-extension && npm install && cd ..
```

---

## 🔑 Environment Variable Requirements

Create a `.env` file in the root directory by copying `.env.example`:

```bash
cp .env.example .env
```

### Required Configuration Key Breakdown

| Variable | Description |
|---|---|
| `ARB_SEPOLIA_RPC_URL` | Public RPC endpoint for Arbitrum Sepolia (e.g. `https://sepolia-rollup.arbitrum.io/rpc`) |
| `POLICY_REGISTRY_ADDRESS` | Deployed `PolicyRegistry` smart contract address on Arbitrum Sepolia |
| `MASTER_KEY` | 32-byte hex string used for AES-256 encryption (`openssl rand -hex 32`) |
| `GATEKEEPER_PORT` | Port for the Gatekeeper HTTP service (default: `8787`) |
| `PROMPTSHIELD_AGENT_KEY` | Private key of the target AI Agent wallet |
| `DEMO_OWNER_ADDRESS` | Public wallet address of the repository owner |
| `NEXT_PUBLIC_POLICY_REGISTRY_ADDRESS` | Contract address exposed to the Web Frontend |
| `NEXT_PUBLIC_GATEKEEPER_URL` | Gatekeeper URL for frontend requests (`http://localhost:8787`) |

---

## 🚀 How to Run the Project Locally

PromptShield runs as three main services working together:

### Terminal 1: Run the Gatekeeper Service
The Gatekeeper verifies signatures, checks smart contract permissions, and streams decrypted files.
```bash
cd gatekeeper
npm run serve
```
> Listening on `http://localhost:8787`

### Terminal 2: Seed the Demo Project
Registers the demo codebase and generates encrypted manifests.
```bash
cd gatekeeper
npm run seed
```

### Terminal 3: Run the Web Dashboard
Launches the interactive Next.js permission console.
```bash
cd web
npm run dev
```
> Open **`http://localhost:3000`** in your browser.

---

## 🧪 How to Test & Use the Project

### Method 1: Automated E2E Protocol Test (No AI Client Needed)
Verify the complete end-to-end flow over MCP stdio transport:
```bash
cd mcp
npm run e2e
```
This test automatically verifies:
1. Tool discovery (`list_accessible_files`, `read_file`).
2. Denial of file reads prior to on-chain grants.
3. Access granted to `src/auth` files after an on-chain grant.
4. Blocked access to ungranted sensitive files (`.env`).
5. Instant revocation enforcement.

---

### Method 2: Interactive Web Dashboard
1. Open **`http://localhost:3000`**.
2. Click **`Connect Wallet`** and connect your MetaMask wallet on Arbitrum Sepolia.
3. Scroll down to the **PromptShield Access Console**.
4. Click **`Unlock File List`** in **Step 1** to sign the owner signature and view repository files.
5. Select specific files, enter the Agent Wallet Address, set the TTL duration (e.g., 10 minutes), and click **`Grant Access`**.

---

### Method 3: VS Code Extension
1. Open the project in VS Code:
   ```bash
   code .
   ```
2. Press **`F5`** (or open **Run and Debug** -> **Run PromptShield Extension**).
3. In the new test window, click the **Shield Icon 🛡️** in the left activity bar.
4. View live Gatekeeper status, unlock project files, and manage access directly inside VS Code!

---

### Method 4: Connecting AI Agents (Claude Code, Cursor, Roo Code)
Add PromptShield to your AI agent's configuration file (`.mcp.json`):

```json
{
  "mcpServers": {
    "promptshield": {
      "command": "node",
      "args": ["/absolute/path/to/PromptShield/mcp/out/index.js"]
    }
  }
}
```

Now, when you ask your AI assistant to read a file, it routes requests through PromptShield and respects your on-chain permissions!

### Team Members 
1.Nandana Jusjith
2.Prince Patel
3.Ridham Jain
