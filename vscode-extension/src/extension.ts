import * as vscode from 'vscode';
import { PromptShieldSidebarProvider } from './sidebarProvider';

export function activate(context: vscode.ExtensionContext) {
  console.log('PromptShield Extension is now active!');

  const sidebarProvider = new PromptShieldSidebarProvider(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(PromptShieldSidebarProvider.viewType, sidebarProvider)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('promptshield.refresh', () => {
      sidebarProvider.checkStatusAndLoad();
      vscode.window.showInformationMessage('PromptShield: Refreshed project file status.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('promptshield.openDashboard', () => {
      vscode.env.openExternal(vscode.Uri.parse('http://localhost:3000'));
    })
  );
}

export function deactivate() {}
