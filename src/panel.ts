import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Board, buildBoard, ChatCard, Override } from './board';
import { detect, Role, ROLES } from './classify';
import { Decision } from './conductor/state';
import { isAgentRole, Runs } from './runs';
import { listProjects, Project, ProjectStore, projectSlug } from './store';
import { VsCodeChat, VsCodeTitles } from './titles';

const OVERRIDES_KEY = 'agentOrganizer.overrides';
const PROJECT_KEY = 'agentOrganizer.project';
const POLL_MS = 2000;
const TITLES_MS = 15000;

type FromWebview =
  | { type: 'ready' }
  | { type: 'project'; dir: string }
  | { type: 'copy' | 'open' | 'edit'; id: string }
  | { type: 'setKey' }
  | { type: 'startPhase'; phase: string; brief: string }
  | { type: 'resumeRun' | 'stopRun' | 'openRun'; phase: string }
  | { type: 'decide'; phase: string; decision: Decision }
  | { type: 'openFile'; file: string };

/** The Board view: reads transcripts while visible and draws them by phase. */
export class OrganizerPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'agentOrganizer.board';

  private view?: vscode.WebviewView;
  private store?: ProjectStore;
  private titles: VsCodeTitles;
  private titleMap = new Map<string, VsCodeChat>();
  private titlesAt = 0;
  private board?: Board;
  private poll?: NodeJS.Timeout;
  private project?: Project;
  private runsJson = '';
  private hasKey = false;

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly runs: Runs) {
    this.titles = new VsCodeTitles(sessionDataDir(ctx));
    ctx.subscriptions.push(ctx.secrets.onDidChange(() => this.refresh()));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.watch());
    view.onDidDispose(() => {
      this.view = undefined;
      this.watch();
    });
    this.watch();
  }

  /** Re-reads everything and redraws. */
  refresh(): void {
    this.store = undefined;
    this.titlesAt = 0;
    this.tick();
  }

  dispose(): void {
    clearInterval(this.poll);
  }

  private watch(): void {
    clearInterval(this.poll);
    this.poll = undefined;
    if (this.view?.visible) {
      this.poll = setInterval(() => this.tick(), POLL_MS);
      this.tick(true);
    }
  }

  private tick(force = false): void {
    if (!this.view?.visible) {
      return;
    }
    const projects = listProjects(projectsRoot());
    this.project = this.chooseProject(projects);
    const dir = this.project?.dir;
    if (this.store?.dir !== dir) {
      this.store = dir ? new ProjectStore(dir) : undefined;
      force = true;
    }
    let changed = this.store?.refresh() ?? false;
    const runs = JSON.stringify(this.runs.list(this.projectPath()));
    if (runs !== this.runsJson) {
      this.runsJson = runs;
      changed = true;
    }
    if (Date.now() - this.titlesAt > TITLES_MS) {
      this.titleMap = this.titles.read();
      this.titlesAt = Date.now();
      changed = true;
    }
    if (changed || force) {
      void this.render(projects);
    }
  }

  private async render(projects: Project[]): Promise<void> {
    this.hasKey = await this.runs.hasKey();
    const overrides = this.ctx.globalState.get<Record<string, Override>>(OVERRIDES_KEY, {});
    this.board = buildBoard(this.store?.stats() ?? [], this.titleMap, overrides);
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    void this.view?.webview.postMessage({
      type: 'board',
      board: this.board,
      projects: projects.map(p => ({ dir: p.dir, label: p.label })),
      selected: this.store?.dir,
      projectPath: this.projectPath(),
      runs: JSON.parse(this.runsJson || '[]'),
      hasKey: this.hasKey,
      budgetUsd: config.get<number>('phaseBudgetUsd', 50),
      warnTokens: config.get<number>('warnTokens', 150000),
      limitTokens: config.get<number>('limitTokens', 250000),
    });
  }

  /** The saved choice, else the open workspace's project, else the most recent one. */
  private chooseProject(projects: Project[]): Project | undefined {
    const saved = this.ctx.workspaceState.get<string>(PROJECT_KEY);
    const slugs = (vscode.workspace.workspaceFolders ?? []).map(f => projectSlug(f.uri.fsPath).toLowerCase());
    return projects.find(p => p.dir === saved)
      ?? projects.find(p => slugs.includes(path.basename(p.dir).toLowerCase()))
      ?? projects[0];
  }

  /** The selected project's folder; phase runs live in its handoff/ folder. */
  private projectPath(): string | undefined {
    return this.project?.path ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  private async onMessage(m: FromWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.tick(true);
        return;
      case 'project':
        await this.ctx.workspaceState.update(PROJECT_KEY, m.dir);
        this.tick(true);
        return;
      case 'copy': {
        const reply = this.store?.lastReply(m.id);
        if (reply) {
          await vscode.env.clipboard.writeText(reply);
          void vscode.window.setStatusBarMessage('Last reply copied', 3000);
        }
        return;
      }
      case 'open': {
        const chatId = this.findCard(m.id)?.vscodeChatId;
        if (chatId && await this.openVsCodeChat(chatId)) {
          return;
        }
        const reply = this.store?.lastReply(m.id);
        if (reply) {
          const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: reply });
          await vscode.window.showTextDocument(doc, { preview: true });
        }
        return;
      }
      case 'edit':
        await this.edit(m.id);
        return;
      case 'setKey':
        await this.runs.setKey();
        return;
      case 'openFile': {
        const project = this.projectPath();
        if (project && m.file) {
          await vscode.window.showTextDocument(vscode.Uri.file(path.resolve(project, m.file)), { preview: true });
        }
        return;
      }
      default:
        await this.onRunMessage(m);
    }
  }

  private async onRunMessage(m: FromWebview): Promise<void> {
    const project = this.projectPath();
    if (!project) {
      void vscode.window.showWarningMessage('Open the project folder first.');
      return;
    }
    switch (m.type) {
      case 'startPhase': {
        if (!m.phase.trim() || !m.brief.trim()) {
          void vscode.window.showWarningMessage('A phase needs a name and a brief.');
          return;
        }
        const phase = await this.runs.start(project, m.phase, m.brief);
        if (phase) {
          await vscode.commands.executeCommand('agentOrganizer.openRun', project, phase);
        }
        break;
      }
      case 'openRun':
        await vscode.commands.executeCommand('agentOrganizer.openRun', project, m.phase);
        return;
      case 'resumeRun':
        await this.runs.resume(project, m.phase);
        break;
      case 'stopRun':
        this.runs.stop(project, m.phase);
        break;
      case 'decide':
        if (m.decision.to !== undefined && !isAgentRole(m.decision.to)) {
          return;
        }
        this.runs.decide(project, m.phase, m.decision);
        break;
      default:
        return;
    }
    setTimeout(() => this.tick(true), 300);
  }

  /** Lets the owner correct a chat's role or phase. */
  private async edit(id: string): Promise<void> {
    const card = this.findCard(id);
    if (!card) {
      return;
    }
    const overrides = { ...this.ctx.globalState.get<Record<string, Override>>(OVERRIDES_KEY, {}) };
    const current = overrides[id] ?? {};
    const detected = detect(this.store?.stats().find(s => s.id === id)?.firstPrompt ?? '').role;
    const role = await vscode.window.showQuickPick(
      [
        { label: 'automatic', description: `detected: ${detected}`, role: undefined },
        ...ROLES.map(r => ({ label: r, description: r === current.role ? 'current' : '', role: r as Role | undefined })),
      ],
      { title: `Role for "${card.title}"` },
    );
    if (!role) {
      return;
    }
    const phase = await vscode.window.showInputBox({
      title: `Phase for "${card.title}"`,
      prompt: 'A phase such as Z1. Leave empty to detect it automatically.',
      value: current.phase ?? '',
    });
    if (phase === undefined) {
      return;
    }
    const next: Override = { role: role.role, phase: phase.trim() || undefined };
    if (next.role || next.phase) {
      overrides[id] = next;
    } else {
      delete overrides[id];
    }
    await this.ctx.globalState.update(OVERRIDES_KEY, overrides);
    this.tick(true);
  }

  /** Hands VS Code the same link its own chat list uses; false if nothing opened it. */
  private async openVsCodeChat(chatId: string): Promise<boolean> {
    try {
      return await vscode.env.openExternal(vscode.Uri.parse(`agent-host-session://ahp-session/${chatId}`));
    } catch {
      return false;
    }
  }

  private findCard(id: string): ChatCard | undefined {
    const all = [...(this.board?.unsorted ?? []), ...(this.board?.phases ?? []).flatMap(p => Object.values(p.columns).flat())];
    return all.find(c => c.id === id);
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.js'));
    const common = webview.asWebviewUri(vscode.Uri.joinPath(media, 'common.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${css}" rel="stylesheet">
</head>
<body>
<div id="runs"></div>
<div id="app"><p class="muted">Reading chats...</p></div>
<script nonce="${nonce}" src="${common}"></script>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

export function projectsRoot(): string {
  const configured = vscode.workspace.getConfiguration('agentOrganizer').get<string>('claudeProjectsDir');
  return configured || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/** VS Code's agent session store sits beside its User folder: <data>/User/globalStorage/<ext> -> <data>/agentSessionData. */
function sessionDataDir(ctx: vscode.ExtensionContext): string {
  const configured = vscode.workspace.getConfiguration('agentOrganizer').get<string>('vscodeSessionDataDir');
  return configured || path.resolve(ctx.globalStorageUri.fsPath, '..', '..', '..', 'agentSessionData');
}
