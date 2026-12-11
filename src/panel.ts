import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChatCard, Override } from './board';
import { detect, phaseName, Role, ROLES } from './classify';
import { Notifier } from './notify';
import { handoverPrompt } from './relay/hooks';
import { ORGANIZER_DIR } from './relay/install';
import { listedProjects } from './store';
import { VsCodeChat, VsCodeTitles } from './titles';
import { ProjectWatch } from './watch';

const OVERRIDES_KEY = 'agentOrganizer.overrides';
const PROJECT_KEY = 'agentOrganizer.project';
const POLL_MS = 2000;
const TITLES_MS = 15000;

type FromWebview =
  | { type: 'ready' | 'setupRelay' | 'copyDirectorPrompt' | 'openSettings' }
  | { type: 'project'; path: string }
  | { type: 'copy' | 'open' | 'edit' | 'copyHandover'; id: string }
  | { type: 'openFile'; file: string };

/**
 * The Board view. Every listed project is read in the background, so the
 * notifier can tell the owner when a chat needs them; the selected one is
 * drawn while the view is visible.
 */
export class OrganizerPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'agentOrganizer.board';

  private view?: vscode.WebviewView;
  private watches = new Map<string, ProjectWatch>();
  private titles: VsCodeTitles;
  private titleMap = new Map<string, VsCodeChat>();
  private titlesAt = 0;
  private readonly poll: NodeJS.Timeout;
  private readonly notifier: Notifier;

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.titles = new VsCodeTitles(sessionDataDir(ctx));
    this.notifier = new Notifier(c => this.open(c), c => this.copyHandover(c));
    this.poll = setInterval(() => this.tick(), POLL_MS);
    this.tick(true);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = html(view.webview, media);
    view.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.render());
    view.onDidDispose(() => {
      this.view = undefined;
    });
  }

  /** Re-reads everything and redraws. */
  refresh(): void {
    this.watches.clear();
    this.titlesAt = 0;
    this.tick(true);
  }

  dispose(): void {
    clearInterval(this.poll);
    this.notifier.dispose();
  }

  private tick(force = false): void {
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    const projects = listedProjects(projectsRoot(), config.get<string[]>('projectFolders', []));
    const next = new Map<string, ProjectWatch>();
    for (const p of projects) {
      const key = p.path.toLowerCase();
      next.set(key, this.watches.get(key) ?? new ProjectWatch(p));
    }
    force ||= next.size !== this.watches.size || [...next.keys()].some(k => !this.watches.has(k));
    this.watches = next;
    if (Date.now() - this.titlesAt > TITLES_MS) {
      this.titleMap = this.titles.read();
      this.titlesAt = Date.now();
      force = true;
    }
    const overrides = this.ctx.globalState.get<Record<string, Override>>(OVERRIDES_KEY, {});
    const limitTokens = config.get<number>('limitTokens', 250000);
    let changed = force;
    for (const w of this.watches.values()) {
      changed = w.update(this.titleMap, overrides, limitTokens, force) || changed;
    }
    if (changed) {
      this.notifier.update([...this.watches.values()].map(w => ({ label: w.project.label, cards: w.cards() })), limitTokens);
      this.render();
    }
  }

  private render(): void {
    if (!this.view?.visible) {
      return;
    }
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    const selected = this.selected();
    void this.view.webview.postMessage({
      type: 'board',
      board: selected?.board,
      projects: [...this.watches.values()].map(w => ({ path: w.project.path, label: w.project.label })),
      selected: selected?.project.path,
      setUp: !!selected && fs.existsSync(path.join(selected.project.path, ORGANIZER_DIR, 'director.md')),
      warnTokens: config.get<number>('warnTokens', 150000),
      limitTokens: config.get<number>('limitTokens', 250000),
    });
  }

  /** The owner's choice, else the first listed project. */
  private selected(): ProjectWatch | undefined {
    const saved = this.ctx.workspaceState.get<string>(PROJECT_KEY)?.toLowerCase();
    return (saved && this.watches.get(saved)) || this.watches.values().next().value;
  }

  private async onMessage(m: FromWebview): Promise<void> {
    const selected = this.selected();
    switch (m.type) {
      case 'ready':
        this.render();
        return;
      case 'project':
        await this.ctx.workspaceState.update(PROJECT_KEY, m.path);
        this.render();
        return;
      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'agentOrganizer.projectFolders');
        return;
      case 'setupRelay':
        await vscode.commands.executeCommand('agentOrganizer.setupRelay', selected?.project.path);
        this.render();
        return;
      case 'copyDirectorPrompt':
        await this.copyDirectorPrompt(selected);
        return;
      case 'openFile':
        if (selected && m.file) {
          await vscode.window.showTextDocument(vscode.Uri.file(path.resolve(selected.project.path, m.file)), { preview: true });
        }
        return;
    }
    const card = selected?.cards().find(c => c.id === m.id);
    if (!selected || !card) {
      return;
    }
    switch (m.type) {
      case 'copy': {
        const reply = selected.store.lastReply(card.id);
        if (reply) {
          await vscode.env.clipboard.writeText(reply);
          void vscode.window.setStatusBarMessage('Last reply copied', 3000);
        }
        return;
      }
      case 'open':
        await this.open(card, selected.store.lastReply(card.id));
        return;
      case 'copyHandover':
        await this.copyHandover(card);
        return;
      case 'edit':
        await this.edit(card, selected.store.stats().find(s => s.id === card.id)?.firstPrompt ?? '');
        return;
    }
  }

  /** Copies the prompt that starts a director; it points to the relay files, so a project without them is offered the setup. */
  private async copyDirectorPrompt(selected: ProjectWatch | undefined): Promise<void> {
    await vscode.env.clipboard.writeText(fs.readFileSync(this.ctx.asAbsolutePath(path.join('templates', 'director-prompt.md')), 'utf8'));
    if (selected && !fs.existsSync(path.join(selected.project.path, ORGANIZER_DIR, 'director.md'))) {
      const answer = await vscode.window.showWarningMessage(
        `Director prompt copied. ${selected.project.label} is not set up for the phase relay yet, and the prompt points to its files.`,
        'Set up now',
      );
      if (answer) {
        await vscode.commands.executeCommand('agentOrganizer.setupRelay', selected.project.path);
        this.render();
      }
      return;
    }
    void vscode.window.showInformationMessage('Director prompt copied. Paste it into a new chat in the project.');
  }

  private async copyHandover(card: ChatCard): Promise<void> {
    const limit = vscode.workspace.getConfiguration('agentOrganizer').get<number>('limitTokens', 250000);
    await vscode.env.clipboard.writeText(handoverPrompt(card.inRelay, card.contextNow, limit));
    void vscode.window.showInformationMessage(`Hand-over prompt copied. Paste it into "${card.title}".`);
  }

  /** Opens the chat in VS Code's chat window, or shows its last reply for chats VS Code doesn't hold. */
  private async open(card: ChatCard, lastReply?: string): Promise<void> {
    if (card.vscodeChatId) {
      try {
        if (await vscode.env.openExternal(vscode.Uri.parse(`agent-host-session://ahp-session/${card.vscodeChatId}`))) {
          return;
        }
      } catch {
        // Fall back to the last reply.
      }
    }
    if (lastReply) {
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: lastReply });
      await vscode.window.showTextDocument(doc, { preview: true });
    }
  }

  /** Lets the owner correct a chat's role or phase. */
  private async edit(card: ChatCard, firstPrompt: string): Promise<void> {
    const overrides = { ...this.ctx.globalState.get<Record<string, Override>>(OVERRIDES_KEY, {}) };
    const current = overrides[card.id] ?? {};
    const role = await vscode.window.showQuickPick(
      [
        { label: 'automatic', description: `detected: ${detect(firstPrompt).role}`, role: undefined },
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
    const next: Override = { role: role.role, phase: phaseName(phase) || undefined };
    if (next.role || next.phase) {
      overrides[card.id] = next;
    } else {
      delete overrides[card.id];
    }
    await this.ctx.globalState.update(OVERRIDES_KEY, overrides);
    this.tick(true);
  }
}

function html(webview: vscode.Webview, media: vscode.Uri): string {
  const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${uri('board.css')}" rel="stylesheet">
<link href="${uri('relay.css')}" rel="stylesheet">
</head>
<body>
<div id="app"><p class="muted">Reading chats...</p></div>
<script nonce="${nonce}" src="${uri('common.js')}"></script>
<script nonce="${nonce}" src="${uri('relay.js')}"></script>
<script nonce="${nonce}" src="${uri('board.js')}"></script>
</body>
</html>`;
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
