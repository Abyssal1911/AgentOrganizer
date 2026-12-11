import * as path from 'path';
import * as vscode from 'vscode';
import { AgentRole } from './conductor/protocol';
import { Control, Decision, isAlive, phaseDir, readControl, readState, writeControl } from './conductor/state';
import { beforeAfter, FileEdit } from './edits';
import { JsonlTail } from './jsonl';
import { Runs } from './runs';
import { projectSlug } from './store';
import { SessionTimeline, Turn } from './timeline';

const POLL_MS = 1000;
/** Models offered in the run window; the setting's default is added if missing. */
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'];

type FromRunWindow =
  | { type: 'ready' | 'stop' | 'resume' | 'addFiles' }
  | { type: 'decide'; decision: Decision }
  | { type: 'compose'; to: AgentRole; text: string }
  | { type: 'control'; control: Control }
  | { type: 'diff'; session: string; toolUseId: string; file: string }
  | { type: 'openFile'; file: string };

/** Before and after texts of an edit, served to VS Code's diff editor. */
export class DiffDocuments implements vscode.TextDocumentContentProvider {
  static readonly scheme = 'agent-organizer-diff';
  private docs = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }

  async show(file: string, before: string, after: string, title: string): Promise<void> {
    const id = Date.now().toString(36);
    const left = vscode.Uri.from({ scheme: DiffDocuments.scheme, path: `/${id}/before/${file}` });
    const right = vscode.Uri.from({ scheme: DiffDocuments.scheme, path: `/${id}/after/${file}` });
    this.docs.set(left.toString(), before);
    this.docs.set(right.toString(), after);
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }
}

/** One editor tab per phase run. */
export class RunWindows {
  private windows = new Map<string, RunWindow>();

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly runs: Runs,
    private readonly diffs: DiffDocuments,
    private readonly projectsRoot: () => string,
  ) {}

  show(project: string, phase: string): void {
    const key = `${project.toLowerCase()}|${phase}`;
    const existing = this.windows.get(key);
    if (existing) {
      existing.reveal();
      return;
    }
    const window = new RunWindow(this.ctx, this.runs, this.diffs, this.projectsRoot(), project, phase, () => this.windows.delete(key));
    this.windows.set(key, window);
  }
}

interface TurnView extends Omit<Turn, 'index'> {
  key: string;
  role: AgentRole;
  session: string;
  live: boolean;
  changes: { added: number; removed: number; files: number; byFile: FileEdit[] };
}

class RunWindow {
  private readonly panel: vscode.WebviewPanel;
  private readonly dir: string;
  private timelines = new Map<string, SessionTimeline>();
  private poll: NodeJS.Timeout;
  private lastJson = '';

  constructor(
    ctx: vscode.ExtensionContext,
    private readonly runs: Runs,
    private readonly diffs: DiffDocuments,
    private readonly projectsRoot: string,
    private readonly project: string,
    private readonly phase: string,
    onClose: () => void,
  ) {
    this.dir = phaseDir(project, phase);
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('agentOrganizer.run', `Run ${phase}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    });
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    this.panel.webview.html = html(this.panel.webview, media);
    this.panel.webview.onDidReceiveMessage((m: FromRunWindow) => this.onMessage(m));
    this.poll = setInterval(() => this.tick(), POLL_MS);
    this.panel.onDidDispose(() => {
      clearInterval(this.poll);
      onClose();
    });
  }

  reveal(): void {
    this.panel.reveal();
  }

  private tick(force = false): void {
    const state = readState(this.dir);
    if (!state) {
      return;
    }
    for (const ref of state.sessions) {
      if (!this.timelines.has(ref.id)) {
        this.timelines.set(ref.id, new SessionTimeline(path.join(this.projectsRoot, projectSlug(this.project), `${ref.id}.jsonl`)));
      }
    }
    // The session being started has no record yet; it shows once it replies.
    this.timelines.forEach(t => t.update());
    const turns: TurnView[] = [];
    for (const ref of state.sessions) {
      for (const turn of this.timelines.get(ref.id)?.turns ?? []) {
        turns.push({ ...turn, key: `${ref.id}:${turn.index}`, role: ref.role, session: ref.id, live: false, changes: changesOf(turn) });
      }
    }
    turns.sort((a, b) => a.startedAt - b.startedAt);
    const alive = isAlive(state.pid);
    const last = turns[turns.length - 1];
    if (last && alive && state.status === 'working' && state.activity.startsWith(last.role)) {
      last.live = true;
    }
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    const defaultModel = config.get<string>('model', 'claude-opus-5-5');
    const message = {
      type: 'run',
      run: { ...state, alive },
      turns,
      control: readControl(this.dir),
      models: MODELS.includes(defaultModel) ? MODELS : [defaultModel, ...MODELS],
      defaultModel,
      budgetUsd: config.get<number>('phaseBudgetUsd', 50),
    };
    const json = JSON.stringify(message);
    if (force || json !== this.lastJson) {
      this.lastJson = json;
      void this.panel.webview.postMessage(message);
    }
  }

  private async onMessage(m: FromRunWindow): Promise<void> {
    const state = readState(this.dir);
    switch (m.type) {
      case 'ready':
        this.tick(true);
        return;
      case 'stop':
        this.runs.stop(this.project, this.phase);
        break;
      case 'resume':
        await this.runs.resume(this.project, this.phase);
        break;
      case 'decide':
        await this.decide(m.decision);
        break;
      case 'compose': {
        if (!state || !m.text.trim()) {
          return;
        }
        const working = isAlive(state.pid) && state.status === 'working';
        if (!working && !state.pending) {
          void vscode.window.showWarningMessage('Resume the run first; it has no message waiting to replace.');
          return;
        }
        await this.decide(working
          ? { pendingId: -1, action: 'send', to: m.to, text: m.text, composed: true, interrupt: true }
          : { pendingId: state.pending!.id, action: 'send', to: m.to, text: m.text, composed: true });
        break;
      }
      case 'control':
        writeControl(this.dir, m.control);
        break;
      case 'diff':
        await this.showDiff(m.session, m.toolUseId, m.file);
        return;
      case 'openFile':
        await vscode.window.showTextDocument(vscode.Uri.file(path.resolve(this.project, m.file)), { preview: true });
        return;
      case 'addFiles': {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: true, defaultUri: vscode.Uri.file(this.project), openLabel: 'Add to message' });
        if (picked?.length) {
          const files = picked.map(u => path.relative(this.project, u.fsPath).replace(/\\/g, '/'));
          void this.panel.webview.postMessage({ type: 'files', files });
        }
        return;
      }
    }
    setTimeout(() => this.tick(true), 300);
  }

  /** Writes the decision; a run whose conductor isn't running is resumed to act on it. */
  private async decide(decision: Decision): Promise<void> {
    const state = readState(this.dir);
    this.runs.decide(this.project, this.phase, decision);
    if (state && !isAlive(state.pid) && state.status !== 'done') {
      await this.runs.resume(this.project, this.phase);
    }
  }

  private async showDiff(session: string, toolUseId: string, file: string): Promise<void> {
    const transcript = path.join(this.projectsRoot, projectSlug(this.project), `${session}.jsonl`);
    const rows = new JsonlTail(transcript).read()?.rows ?? [];
    const row = rows.find(r => r.type === 'user' && r.toolUseResult
      && (r.message?.content ?? []).some((c: any) => c?.type === 'tool_result' && c.tool_use_id === toolUseId));
    const texts = row && beforeAfter(row.toolUseResult);
    if (!texts) {
      void vscode.window.showWarningMessage('That edit is no longer in the session\'s record.');
      return;
    }
    await this.diffs.show(file, texts.before, texts.after, `${path.basename(file)} (edit in run ${this.phase})`);
  }
}

function changesOf(turn: Turn): TurnView['changes'] {
  const byFile = new Map<string, FileEdit>();
  for (const item of turn.items) {
    if (item.kind === 'edit') {
      const f = byFile.get(item.file) ?? { file: item.file, added: 0, removed: 0 };
      f.added += item.added;
      f.removed += item.removed;
      byFile.set(item.file, f);
    }
  }
  const files = [...byFile.values()].sort((a, b) => b.added + b.removed - a.added - a.removed);
  return {
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    files: files.length,
    byFile: files,
  };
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
<link href="${uri('run.css')}" rel="stylesheet">
</head>
<body class="run-window">
<div id="head"></div>
<div id="feed"><p class="muted">Reading the run...</p></div>
<div id="dock"><div id="gate-box"></div><div id="composer"></div></div>
<script nonce="${nonce}" src="${uri('common.js')}"></script>
<script nonce="${nonce}" src="${uri('run.js')}"></script>
</body>
</html>`;
}
