import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChatCard, openAction, Override } from './board';
import { detect, phaseName, Role, ROLES } from './classify';
import { CodexIndex, codexHome } from './codex';
import { mergeBranch, MergeOffer, mergeProposal, proposalStamp } from './merge';
import { Notifier } from './notify';
import { handoverPrompt } from './relay/hooks';
import { hookHealth, ORGANIZER_DIR } from './relay/install';
import { handoverLimits, limitFor, Resume } from './relay/limits';
import { RelaySettings } from './relay/view';
import { timerPrompt, wakePrompt } from './runs';
import { listedProjects } from './store';
import { VsCodeChat, VsCodeTitles } from './titles';
import { ProjectWatch } from './watch';

const OVERRIDES_KEY = 'agentOrganizer.overrides';
/** Per project path (lower case), per phase: the step the owner let go on after a stop. */
const RESUMES_KEY = 'agentOrganizer.resumes';
const PROJECT_KEY = 'agentOrganizer.project';
/** Per project path (lower case): how the owner arranged its board. */
const VIEW_KEY = 'agentOrganizer.view';
const POLL_MS = 2000;
const TITLES_MS = 15000;
/** How long the board keeps a merge offer before asking git again; a new proposal is checked at once. */
const MERGE_RECHECK_MS = 30000;

type FromWebview =
  | { type: 'ready' | 'setupRelay' | 'copyDirectorPrompt' | 'openSettings' | 'merge' }
  | { type: 'project'; path: string }
  | { type: 'copy' | 'open' | 'edit' | 'copyHandover'; id: string }
  | { type: 'copyWake'; id: string; taskId: string }
  | { type: 'openFile'; file: string }
  | { type: 'resume'; phase: string }
  | ViewChange;

type ViewChange =
  | { type: 'fold'; key: string; folded: boolean }
  | { type: 'hide'; id: string; lastAt: number }
  | { type: 'pin'; id: string; pinned: boolean }
  | { type: 'expand'; id: string; expanded: boolean };

/** Status groups and phases folded ("status:handover", "phase:Z3"), chats removed from the status strip with their last activity then, pinned unsorted chats, oldest pin first, and archived chats whose card the owner expanded. */
interface BoardView {
  folded: string[];
  /** A removed chat's last activity and when it was removed; a number alone was saved before 0.9.11. */
  hidden: Record<string, number | { lastAt: number; at: number }>;
  pinned: string[];
  expanded: string[];
}

const NO_VIEW: BoardView = { folded: [], hidden: {}, pinned: [], expanded: [] };

/**
 * The Board view. Every listed project is read in the background, so the
 * notifier can tell the owner when a chat needs them; the selected one is
 * drawn while the view is visible.
 */
export class OrganizerPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'agentOrganizer.board';

  private view?: vscode.WebviewView;
  private mergeOffer?: { key: string; at: number; offer?: MergeOffer };
  private watches = new Map<string, ProjectWatch>();
  private titles: VsCodeTitles;
  private codex = new CodexIndex(codexHome(os.homedir()));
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
    const resumes = this.ctx.globalState.get<Record<string, Record<string, Resume>>>(RESUMES_KEY, {});
    const settings = relaySettings(config);
    let changed = force;
    const codex = this.codex.read();
    for (const [key, w] of this.watches) {
      changed = w.update(this.titleMap, overrides, settings, resumes[key] ?? {}, codex, force) || changed;
    }
    if (changed) {
      this.notifier.update([...this.watches.values()].map(w => ({ label: w.project.label, cards: w.cards(), phases: w.board.phases })), settings);
      this.render();
    }
  }

  private render(): void {
    if (!this.view?.visible) {
      return;
    }
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    const selected = this.selected();
    const settings = relaySettings(config);
    void this.view.webview.postMessage({
      type: 'board',
      board: selected?.board,
      projects: [...this.watches.values()].map(w => ({ path: w.project.path, label: w.project.label })),
      selected: selected?.project.path,
      setUp: !!selected && fs.existsSync(path.join(selected.project.path, ORGANIZER_DIR, 'director.md')),
      hooks: selected && hookHealth(this.ctx.asAbsolutePath(path.join('out', 'src')), selected.project.path, settings.limits,
        [...this.watches.values()].map(w => w.project.path)),
      merge: selected && this.offer(selected.project.path),
      view: this.savedView(selected),
      warnTokens: config.get<number>('warnTokens', 150000),
      ...settings,
    });
  }

  /** The merge offer, checked again only when a proposal changes or the last check is old: git takes about 170 ms. */
  private offer(project: string): MergeOffer | undefined {
    const key = `${project}|${proposalStamp(project)}`;
    if (this.mergeOffer?.key !== key || Date.now() - this.mergeOffer.at > MERGE_RECHECK_MS) {
      this.mergeOffer = { key, at: Date.now(), offer: mergeProposal(project) };
    }
    return this.mergeOffer.offer;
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
      case 'merge':
        await this.merge(selected);
        return;
      case 'resume':
        await this.resume(selected, m.phase);
        return;
      case 'fold':
      case 'hide':
      case 'pin':
      case 'expand':
        await this.changeView(selected, m);
        return;
    }
    await this.onCardMessage(m, selected);
  }

  /** A card's buttons. */
  private async onCardMessage(m: FromWebview, selected: ProjectWatch | undefined): Promise<void> {
    const card = 'id' in m ? selected?.cards().find(c => c.id === m.id) : undefined;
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
      case 'copyWake': {
        // A run's alert names its task; a timer's names none.
        const run = card.runs.find(r => r.taskId === m.taskId);
        const text = run ? wakePrompt(run) : card.wakeup && timerPrompt(card.wakeup);
        if (text) {
          await vscode.env.clipboard.writeText(text);
          void vscode.window.showInformationMessage(`Wake prompt copied. Paste it into "${card.title}".`);
        }
        return;
      }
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

  /** The Merge button: runs the director's checked proposal only on the owner's click, after a confirmation, and shows what happened. */
  private async merge(selected: ProjectWatch | undefined): Promise<void> {
    const plan = selected && mergeProposal(selected.project.path)?.plan;
    if (!selected || !plan) {
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      `Merge ${plan.branch} at ${plan.commit.slice(0, 7)} into ${plan.target}?`,
      {
        modal: true,
        detail: `The director's proposal. Makes a merge commit on ${plan.target} in ${selected.project.label}, with the message:
${plan.message}

`
          + `The project's folder stays as it is, and nothing is pushed.`
          + (plan.later ? `\n\n${plan.branch} has ${plan.later} later commit(s); they are not part of this merge.` : '')
          + (plan.uncommitted ?`\n\n${plan.uncommitted} uncommitted file(s) are not part of the merge.` : ''),
      },
      'Merge',
    );
    if (answer !== 'Merge') {
      return;
    }
    const result = mergeBranch(selected.project.path, plan);
    this.mergeOffer = undefined;
    await (result.ok ? vscode.window.showInformationMessage(result.text) : vscode.window.showErrorMessage(result.text, { modal: true }));
    this.render();
  }

  /** The owner lets a stopped relay go on: the current step gets a fresh time cap and may finish over the cost cap. */
  private async resume(selected: ProjectWatch | undefined, phase: string): Promise<void> {
    const view = selected?.board.phases.find(p => p.name === phase)?.relay;
    if (!selected || !view?.clock) {
      return;
    }
    const all = { ...this.ctx.globalState.get<Record<string, Record<string, Resume>>>(RESUMES_KEY, {}) };
    const key = selected.project.path.toLowerCase();
    all[key] = { ...all[key], [phase]: { step: view.clock.step, at: Date.now() } };
    await this.ctx.globalState.update(RESUMES_KEY, all);
    this.tick(true);
    void vscode.window.showInformationMessage(`Relay of phase ${phase} resumed: step ${view.clock.step} ${view.caps.stepHours === undefined ? 'may finish over the cost cap' : `gets a fresh ${view.caps.stepHours}-hour cap`}. `
      + 'Tell the director in its chat that it may go on.');
  }

  /** The selected project's saved view; one saved before v0.9.1 has no expanded cards. */
  private savedView(selected: ProjectWatch | undefined): BoardView {
    const saved = selected && this.ctx.globalState.get<Record<string, BoardView>>(VIEW_KEY, {})[selected.project.path.toLowerCase()];
    return { ...NO_VIEW, ...saved };
  }

  /** Folds, removals from the status strip, pins and expanded cards on the selected project's board; chats gone from the project are dropped. */
  private async changeView(selected: ProjectWatch | undefined, m: ViewChange): Promise<void> {
    if (!selected) {
      return;
    }
    const all = { ...this.ctx.globalState.get<Record<string, BoardView>>(VIEW_KEY, {}) };
    const old = this.savedView(selected);
    const ids = new Set(selected.cards().map(c => c.id));
    const folded = old.folded.filter(k => m.type !== 'fold' || k !== m.key);
    const hidden = Object.fromEntries(Object.entries(old.hidden).filter(([id]) => ids.has(id)));
    const pinned = old.pinned.filter(id => ids.has(id) && (m.type !== 'pin' || id !== m.id));
    const expanded = old.expanded.filter(id => ids.has(id) && (m.type !== 'expand' || id !== m.id));
    if (m.type === 'fold' && m.folded) {
      folded.push(m.key);
    } else if (m.type === 'hide' && ids.has(m.id)) {
      hidden[m.id] = { lastAt: m.lastAt, at: Date.now() };
    } else if (m.type === 'pin' && m.pinned && ids.has(m.id)) {
      pinned.push(m.id);
    } else if (m.type === 'expand' && m.expanded && ids.has(m.id)) {
      expanded.push(m.id);
    }
    all[selected.project.path.toLowerCase()] = { folded, hidden, pinned, expanded };
    await this.ctx.globalState.update(VIEW_KEY, all);
    this.render();
  }

  private async copyHandover(card: ChatCard): Promise<void> {
    const limit = limitFor(handoverLimits(vscode.workspace.getConfiguration('agentOrganizer')), card.role);
    await vscode.env.clipboard.writeText(handoverPrompt(card.inRelay, card.contextNow, limit, card.role));
    void vscode.window.showInformationMessage(`Hand-over prompt copied. Paste it into "${card.title}".`);
  }

  /** Opens the chat in VS Code's chat window, or shows its last reply for chats VS Code doesn't hold, or says it has neither. */
  private async open(card: ChatCard, lastReply?: string): Promise<void> {
    const action = openAction(card, lastReply);
    if ('link' in action) {
      try {
        if (await vscode.env.openExternal(vscode.Uri.parse(action.link))) {
          return;
        }
      } catch {
        // Fall back to the last reply.
      }
    }
    if (lastReply) {
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: lastReply });
      await vscode.window.showTextDocument(doc, { preview: true });
    } else {
      void vscode.window.showInformationMessage(`"${card.title}" has no VS Code chat to open and no reply yet.`);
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
<script nonce="${nonce}" src="${uri('status.js')}"></script>
<script nonce="${nonce}" src="${uri('runs.js')}"></script>
<script nonce="${nonce}" src="${uri('relay.js')}"></script>
<script nonce="${nonce}" src="${uri('board.js')}"></script>
</body>
</html>`;
}

function relaySettings(config: vscode.WorkspaceConfiguration): RelaySettings {
  return {
    limits: handoverLimits(config),
    noReplyMs: config.get<number>('noReplyMinutes', 10) * 60000,
    stepHours: config.get<number>('stepHours', 3),
    stepsPerRun: config.get<number>('stepsPerRun', 3),
  };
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
