import * as vscode from 'vscode';
import { Board, buildBoard, Override } from './board';
import { mirror } from './relay/mirror';
import { Resume } from './relay/limits';
import { exemptState, writeExempt } from './relay/exempt';
import { writeStop } from './relay/phase';
import { readCharter, relayEntries, RelaySettings, relayViews } from './relay/view';
import { Project, ProjectStore } from './store';
import { VsCodeChat } from './titles';

/** One listed project, read in the background so alerts work with the panel closed. */
export class ProjectWatch {
  readonly store: ProjectStore;
  board: Board = { phases: [], unsorted: [], costUsd: 0 };

  constructor(readonly project: Project) {
    this.store = new ProjectStore(project.dir);
  }

  /** Reads new transcript lines; rebuilds the board when anything changed, or when forced. Returns true then. */
  update(titles: Map<string, VsCodeChat>, overrides: Record<string, Override>, settings: RelaySettings, resumes: Record<string, Resume>, force: boolean): boolean {
    if (!this.store.refresh() && !force) {
      return false;
    }
    const stats = this.store.stats();
    this.board = buildBoard(stats, titles, overrides);
    const entries = relayEntries(this.board, stats);
    let files = new Map<string, string>();
    try {
      files = mirror(this.project.path, entries);
    } catch (e) {
      void vscode.window.setStatusBarMessage(`Agent Organizer: could not save relay messages in ${this.project.label} (${e instanceof Error ? e.message : String(e)})`, 10000);
    }
    const views = relayViews(this.board, entries, files, phase => readCharter(this.project.path, phase), settings, Date.now(), resumes);
    for (const group of this.board.phases) {
      group.relay = views.get(group.name);
      const view = group.relay;
      try {
        // The hooks of the phase's chats read it: the director may not go on; every chat is told once.
        writeStop(this.project.path, group.name, view?.stop && view.clock ? { step: view.clock.step, reason: view.stop } : undefined);
        // The Stop hook reads it: the developers the director exempted from the hand-over limit.
        writeExempt(this.project.path, group.name, exemptState(Object.values(group.columns).flat()));
      } catch (e) {
        void vscode.window.setStatusBarMessage(`Agent Organizer: could not record the relay state of ${group.name} (${e instanceof Error ? e.message : String(e)})`, 10000);
      }
    }
    return true;
  }

  cards() {
    return [...this.board.unsorted, ...this.board.phases.flatMap(p => Object.values(p.columns).flat())];
  }
}
