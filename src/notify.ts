import * as vscode from 'vscode';
import { ChatCard } from './board';

/** Chats quiet for longer than this raise nothing: an abandoned question from last week is not news. */
const RECENT_MS = 24 * 3600 * 1000;

export interface Watched {
  label: string;
  cards: ChatCard[];
}

interface Event {
  key: string;
  card: ChatCard;
  text: string;
  kind: 'wait' | 'handover' | 'woken';
}

/**
 * Tells the owner when a chat needs them, even with the panel closed: a
 * status-bar count of chats waiting, and one pop-up per new event.
 */
export class Notifier implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private told = new Set<string>();

  constructor(
    private readonly openChat: (card: ChatCard) => Promise<void>,
    private readonly copyHandover: (card: ChatCard) => Promise<void>,
  ) {
    this.item.command = 'agentOrganizer.board.focus';
  }

  update(projects: Watched[], limitTokens: number, now = Date.now()): void {
    const events = projects.flatMap(p => p.cards
      .filter(c => now - (c.lastAt ?? 0) < RECENT_MS)
      .flatMap(c => eventsOf(p.label, c, limitTokens)));
    const live = new Set(events.map(e => e.key));
    for (const e of events.filter(e => !this.told.has(e.key))) {
      void this.notify(e);
    }
    // An event that ends and comes back is news again.
    this.told = live;
    this.showCount(events);
  }

  dispose(): void {
    this.item.dispose();
  }

  private async notify(e: Event): Promise<void> {
    const actions = e.kind === 'handover' ? ['Copy hand-over prompt', 'Open chat'] : ['Open chat'];
    const show = e.kind === 'woken' ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
    const picked = await show(e.text, ...actions);
    if (picked === 'Open chat') {
      await this.openChat(e.card);
    } else if (picked === 'Copy hand-over prompt') {
      await this.copyHandover(e.card);
    }
  }

  private showCount(events: Event[]): void {
    const waiting = events.filter(e => e.kind === 'wait');
    const handovers = events.filter(e => e.kind === 'handover');
    if (!waiting.length && !handovers.length) {
      this.item.hide();
      return;
    }
    const parts = [
      waiting.length ? `${waiting.length} waiting for you` : '',
      handovers.length ? `${handovers.length} to hand over` : '',
    ].filter(Boolean);
    this.item.text = `$(bell-dot) ${parts.join(' · ')}`;
    this.item.tooltip = [...waiting, ...handovers].map(e => e.text).join('\n');
    this.item.backgroundColor = new vscode.ThemeColor(waiting.length ? 'statusBarItem.errorBackground' : 'statusBarItem.warningBackground');
    this.item.show();
  }
}

function eventsOf(project: string, c: ChatCard, limitTokens: number): Event[] {
  const name = `${project}: ${c.title}`;
  const out: Event[] = [];
  if (c.waitingForOwner) {
    out.push({ key: `wait:${c.id}`, card: c, kind: 'wait', text: `${name} waits for your answer.` });
  }
  if (c.inRelay && c.contextNow >= limitTokens) {
    out.push({ key: `handover:${c.id}`, card: c, kind: 'handover', text: `${name} is past the size limit (${Math.round(c.contextNow / 1000)}k) and should hand over.` });
  }
  if (c.wokenWhileWaiting) {
    out.push({ key: `woken:${c.id}:${c.wokenWhileWaiting}`, card: c, kind: 'woken', text: `${name} got a chat message while waiting for you; check it did not act on it.` });
  }
  return out;
}
