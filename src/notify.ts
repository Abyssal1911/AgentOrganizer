import * as vscode from 'vscode';
import { ChatCard, PhaseGroup } from './board';
import { countText, directorModels, Event, eventsOf, EventTracker, stopEvents } from './events';
import { RelaySettings } from './relay/view';

export interface Watched {
  label: string;
  cards: ChatCard[];
  phases: PhaseGroup[];
}

/**
 * Tells the owner when a chat needs them, even with the panel closed: a
 * status-bar count of chats waiting, and one pop-up per new event.
 */
export class Notifier implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private tracker = new EventTracker();

  constructor(
    private readonly openChat: (card: ChatCard) => Promise<void>,
    private readonly copyHandover: (card: ChatCard) => Promise<void>,
  ) {
    this.item.command = 'agentOrganizer.board.focus';
  }

  update(projects: Watched[], settings: RelaySettings, now = Date.now()): void {
    const events = projects.flatMap(p => {
      const directors = directorModels(p.phases);
      return [
        ...stopEvents(p.label, p.phases, now),
        ...p.cards.flatMap(c => eventsOf(p.label, c, settings.limits, now, settings.noReplyMs, c.phase && directors.get(c.phase))),
      ];
    });
    for (const e of this.tracker.update(events)) {
      void this.notify(e);
    }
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
    const text = countText(events);
    if (!text) {
      this.item.hide();
      return;
    }
    this.item.text = `$(bell-dot) ${text}`;
    this.item.tooltip = events.filter(e => e.kind !== 'woken').map(e => e.text).join('\n');
    this.item.backgroundColor = new vscode.ThemeColor(events.some(e => e.kind === 'wait' || e.kind === 'stop') ? 'statusBarItem.errorBackground' : 'statusBarItem.warningBackground');
    this.item.show();
  }
}
