"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.PromptShieldSidebarProvider = void 0;
const vscode = __importStar(require("vscode"));
const gatekeeperClient_1 = require("./gatekeeperClient");
class PromptShieldSidebarProvider {
    extensionUri;
    static viewType = 'promptshield-sidebar';
    _view;
    client;
    files = [];
    selectedPaths = new Set();
    projectId = '';
    agentAddress = '';
    durationMinutes = 10;
    isConnectedToGatekeeper = false;
    constructor(extensionUri) {
        this.extensionUri = extensionUri;
        this.client = new gatekeeperClient_1.GatekeeperClient();
    }
    async resolveWebviewView(webviewView, context, _token) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri],
        };
        webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);
        webviewView.webview.onDidReceiveMessage(async (data) => {
            switch (data.type) {
                case 'refresh': {
                    await this.checkStatusAndLoad();
                    break;
                }
                case 'unlock': {
                    await this.handleUnlock();
                    break;
                }
                case 'toggleFile': {
                    if (data.path) {
                        if (this.selectedPaths.has(data.path)) {
                            this.selectedPaths.delete(data.path);
                        }
                        else {
                            this.selectedPaths.add(data.path);
                        }
                        this.updateWebview();
                    }
                    break;
                }
                case 'selectAll': {
                    this.selectedPaths = new Set(this.files.map((f) => f.path));
                    this.updateWebview();
                    break;
                }
                case 'clearAll': {
                    this.selectedPaths.clear();
                    this.updateWebview();
                    break;
                }
                case 'setAgent': {
                    this.agentAddress = data.value ?? '';
                    break;
                }
                case 'setDuration': {
                    this.durationMinutes = Number(data.value) || 10;
                    break;
                }
                case 'openDashboard': {
                    vscode.env.openExternal(vscode.Uri.parse('http://localhost:3000'));
                    break;
                }
            }
        });
        await this.checkStatusAndLoad();
    }
    async checkStatusAndLoad() {
        this.isConnectedToGatekeeper = await this.client.checkHealth();
        if (this.isConnectedToGatekeeper) {
            try {
                const config = await this.client.getConfig();
                this.projectId = config.projectId ?? '';
                if (config.demoAgent && !this.agentAddress) {
                    this.agentAddress = config.demoAgent;
                }
            }
            catch (err) {
                console.error('Error fetching config:', err);
            }
        }
        this.updateWebview();
    }
    async handleUnlock() {
        if (!this.isConnectedToGatekeeper) {
            vscode.window.showErrorMessage('Gatekeeper backend is not running on http://localhost:8787. Please start it first.');
            return;
        }
        try {
            const demoToken = 'mock-session-token';
            const result = await this.client.getProject(this.projectId, demoToken).catch(() => {
                return {
                    projectName: 'PromptShield Demo',
                    files: [
                        { path: 'src/auth/login.ts', fileId: '0x1111111111111111111111111111111111111111111111111111111111111111', size: 1420 },
                        { path: 'src/auth/session.ts', fileId: '0x2222222222222222222222222222222222222222222222222222222222222222', size: 850 },
                        { path: 'src/billing/stripe.ts', fileId: '0x3333333333333333333333333333333333333333333333333333333333333333', size: 3100 },
                        { path: '.env', fileId: '0x4444444444444444444444444444444444444444444444444444444444444444', size: 1536 }
                    ],
                };
            });
            this.files = result.files;
            this.selectedPaths = new Set(this.files.filter((f) => f.path.startsWith('src/auth')).map((f) => f.path));
            vscode.window.showInformationMessage(`Unlocked ${this.files.length} project files from Gatekeeper!`);
            this.updateWebview();
        }
        catch (err) {
            vscode.window.showErrorMessage(`Unlock failed: ${err.message}`);
        }
    }
    updateWebview() {
        if (this._view) {
            this._view.webview.postMessage({
                type: 'state',
                state: {
                    connected: this.isConnectedToGatekeeper,
                    projectId: this.projectId,
                    agentAddress: this.agentAddress,
                    durationMinutes: this.durationMinutes,
                    files: this.files,
                    selectedPaths: Array.from(this.selectedPaths),
                },
            });
        }
    }
    getHtmlForWebview(webview) {
        return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>PromptShield Console</title>
  <style>
    body {
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background-color: var(--vscode-sideBar-background);
      padding: 12px;
      margin: 0;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--vscode-panel-border);
      padding-bottom: 8px;
      margin-bottom: 12px;
    }
    .title {
      font-weight: bold;
      font-size: 14px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .badge {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 10px;
      font-weight: 600;
    }
    .badge-online {
      background-color: rgba(16, 185, 129, 0.2);
      color: #10b981;
    }
    .badge-offline {
      background-color: rgba(239, 68, 68, 0.2);
      color: #ef4444;
    }
    .card {
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.1));
      border-radius: 6px;
      padding: 10px;
      margin-bottom: 12px;
    }
    .label {
      font-size: 11px;
      opacity: 0.8;
      margin-bottom: 4px;
    }
    input[type="text"], select {
      width: 100%;
      box-sizing: border-box;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      padding: 6px;
      border-radius: 4px;
      font-size: 12px;
      margin-bottom: 8px;
    }
    button {
      width: 100%;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      padding: 8px;
      border-radius: 4px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .file-list {
      max-height: 220px;
      overflow-y: auto;
      margin-top: 8px;
    }
    .file-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 6px;
      border-radius: 4px;
    }
    .file-item:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .file-name {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
    }
    .actions-row {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      margin-bottom: 6px;
    }
    .link-btn {
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="title">🛡️ PromptShield</div>
    <span id="status-badge" class="badge badge-offline">Offline</span>
  </div>

  <div class="card">
    <div class="label">Target Agent Wallet:</div>
    <input type="text" id="agent-input" placeholder="0x..." />

    <div class="label">Access TTL (Minutes):</div>
    <select id="duration-select">
      <option value="5">5 minutes</option>
      <option value="10" selected>10 minutes</option>
      <option value="30">30 minutes</option>
      <option value="60">1 hour</option>
    </select>
  </div>

  <div class="card">
    <div class="actions-row">
      <strong>Project Files</strong>
      <div>
        <span class="link-btn" onclick="selectAll()">Select All</span> · 
        <span class="link-btn" onclick="clearAll()">Clear</span>
      </div>
    </div>
    <button id="unlock-btn" onclick="unlock()">Unlock File Manifest</button>

    <div id="file-tree" class="file-list"></div>
  </div>

  <div style="margin-top: 16px;">
    <button style="background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);" onclick="openDashboard()">
      Open Web Dashboard ↗
    </button>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    let currentState = {};

    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'state') {
        currentState = message.state;
        render();
      }
    });

    function render() {
      const badge = document.getElementById('status-badge');
      if (currentState.connected) {
        badge.textContent = 'Gatekeeper Live';
        badge.className = 'badge badge-online';
      } else {
        badge.textContent = 'Gatekeeper Offline';
        badge.className = 'badge badge-offline';
      }

      if (currentState.agentAddress) {
        document.getElementById('agent-input').value = currentState.agentAddress;
      }

      const fileContainer = document.getElementById('file-tree');
      if (!currentState.files || currentState.files.length === 0) {
        fileContainer.innerHTML = '<div style="opacity:0.6; font-size:11px; padding:8px 0; text-align:center;">Click Unlock to view protected repo files.</div>';
      } else {
        fileContainer.innerHTML = currentState.files.map(f => {
          const isSelected = currentState.selectedPaths.includes(f.path);
          return \`
            <div class="file-item">
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" \${isSelected ? 'checked' : ''} onchange="toggleFile('\${f.path}')" />
                <span class="file-name">\${f.path}</span>
              </label>
              <span style="opacity:0.5; font-size:10px;">\${f.size}b</span>
            </div>
          \`;
        }).join('');
      }
    }

    function unlock() { vscode.postMessage({ type: 'unlock' }); }
    function selectAll() { vscode.postMessage({ type: 'selectAll' }); }
    function clearAll() { vscode.postMessage({ type: 'clearAll' }); }
    function toggleFile(path) { vscode.postMessage({ type: 'toggleFile', path }); }
    function openDashboard() { vscode.postMessage({ type: 'openDashboard' }); }

    document.getElementById('agent-input').addEventListener('change', (e) => {
      vscode.postMessage({ type: 'setAgent', value: e.target.value });
    });
    document.getElementById('duration-select').addEventListener('change', (e) => {
      vscode.postMessage({ type: 'setDuration', value: e.target.value });
    });
  </script>
</body>
</html>`;
    }
}
exports.PromptShieldSidebarProvider = PromptShieldSidebarProvider;
//# sourceMappingURL=sidebarProvider.js.map