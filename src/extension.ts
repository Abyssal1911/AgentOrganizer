import * as vscode from 'vscode';
import { OrganizerPanel, projectsRoot } from './panel';
import { writeProjectLists } from './relay/install';
import { setUpRelay } from './relay/setup';
import { listedProjects } from './store';

export function activate(ctx: vscode.ExtensionContext): void {
  const panel = new OrganizerPanel(ctx);
  // The relay's hooks read the owner's project folders from each project; a folder dropped from the list gets the new one too.
  const folders = () => listedProjects(projectsRoot(), vscode.workspace.getConfiguration('agentOrganizer').get<string[]>('projectFolders', [])).map(p => p.path);
  let listed = folders();
  writeProjectLists(listed, listed);
  ctx.subscriptions.push(
    panel,
    vscode.window.registerWebviewViewProvider(OrganizerPanel.viewId, panel),
    vscode.commands.registerCommand('agentOrganizer.refresh', () => panel.refresh()),
    vscode.commands.registerCommand('agentOrganizer.setupRelay', (project?: string) => setUpRelay(ctx, projectsRoot(), project)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('agentOrganizer.projectFolders')) {
        const next = folders();
        writeProjectLists(next, [...listed, ...next]);
        listed = next;
      }
      if (e.affectsConfiguration('agentOrganizer')) {
        panel.refresh();
      }
    }),
  );
}

export function deactivate(): void {}
