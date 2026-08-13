# PromptShield VS Code Extension

On-chain permission management and access-control console for AI agents directly inside VS Code and Cursor.

## Features

- **Sidebar Permission Console**: Manage file-level access grants from the VS Code Activity Bar (`PromptShield`).
- **Gatekeeper Status Monitoring**: Live indicator showing connectivity to the local Gatekeeper service (`http://localhost:8787`).
- **File Manifest Unlocking**: View and select repository files with checkboxes to control what AI agents can read.
- **Time-Bound Grants (TTL)**: Select grant durations (5m, 10m, 30m, 60m) for targeted AI access.

## How to Test Locally

1. Install dependencies and compile the extension:
   ```bash
   cd vscode-extension
   npm install
   npm run compile
   ```

2. Open the project in VS Code:
   - Press `F5` (or go to **Run and Debug** -> **Extension**) to launch a new **Extension Development Host** window.

3. In the new window, look for the **PromptShield (Shield Icon)** in the left activity bar sidebar!
