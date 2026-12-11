import * as vscode from 'vscode';
import { OrganizerPanel } from './panel';
import { Runs } from './runs';

export function activate(ctx: vscode.ExtensionContext): void {
  const runs = new Runs(ctx);
  const panel = new OrganizerPanel(ctx, runs);
  ctx.subscriptions.push(
    panel,
    vscode.window.registerWebviewViewProvider(OrganizerPanel.viewId, panel),
    vscode.commands.registerCommand('agentOrganizer.refresh', () => panel.refresh()),
    vscode.commands.registerCommand('agentOrganizer.setApiKey', () => runs.setKey()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('agentOrganizer')) {
        panel.refresh();
      }
    }),
  );
}

export function deactivate(): void {}
