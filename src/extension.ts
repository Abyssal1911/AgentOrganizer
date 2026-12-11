import * as vscode from 'vscode';
import { OrganizerPanel, projectsRoot } from './panel';
import { Runs } from './runs';
import { DiffDocuments, RunWindows } from './runWindow';

export function activate(ctx: vscode.ExtensionContext): void {
  const runs = new Runs(ctx);
  const panel = new OrganizerPanel(ctx, runs);
  const diffs = new DiffDocuments();
  const runWindows = new RunWindows(ctx, runs, diffs, projectsRoot);
  ctx.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DiffDocuments.scheme, diffs),
    vscode.commands.registerCommand('agentOrganizer.openRun', (project: string, phase: string) => runWindows.show(project, phase)),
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
