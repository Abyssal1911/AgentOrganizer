import * as vscode from 'vscode';
import { OrganizerPanel, projectsRoot } from './panel';
import { setUpRelay } from './relay/setup';

export function activate(ctx: vscode.ExtensionContext): void {
  const panel = new OrganizerPanel(ctx);
  ctx.subscriptions.push(
    panel,
    vscode.window.registerWebviewViewProvider(OrganizerPanel.viewId, panel),
    vscode.commands.registerCommand('agentOrganizer.refresh', () => panel.refresh()),
    vscode.commands.registerCommand('agentOrganizer.setupRelay', (project?: string) => setUpRelay(ctx, projectsRoot(), project)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('agentOrganizer')) {
        panel.refresh();
      }
    }),
  );
}

export function deactivate(): void {}
