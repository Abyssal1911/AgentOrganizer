import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { ChatCard } from '../src/board';
import { zeroUsage } from '../src/pricing';
import { ChatStats, noChanges } from '../src/transcripts';

/** A chat's transcript stats: one call, no turns, $1; the fields given replace these. */
export function chat(id: string, firstPrompt: string, extra: Partial<ChatStats> = {}): ChatStats {
  return {
    id, file: '', firstPrompt, firstAt: 0, lastAt: 0, calls: 1, contextNow: 0, contextPeak: 0,
    totals: zeroUsage(), costUsd: 1, lastReply: '', changes: noChanges(), relay: [], waitingForOwner: false, wokenWhileWaiting: 0,
    turnOpen: false, askingOwner: false, checkIn: '', stepStarts: [], busy: [], runs: [], ...extra,
  };
}

/** A board card for a developer in a relay that ended its turn; the fields given replace these. */
export function card(id: string, extra: Partial<ChatCard> = {}): ChatCard {
  return {
    id, title: id, role: 'developer', stepStarts: [], busy: [], phaseGuessed: false, overridden: false, archived: false, editedProject: false, inRelay: true,
    waitingForOwner: false, wokenWhileWaiting: 0, turnOpen: false, calls: 1, contextNow: 1000, contextPeak: 1000,
    totals: zeroUsage(), costUsd: 0, changes: noChanges(), runs: [], ...extra,
  };
}

/** A DOM element, as far as the Board view's scripts use one. */
export class FakeElement {
  children: (FakeElement | string)[] = [];
  className = '';
  textContent = '';
  title = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  private listeners: Record<string, (() => void)[]> = {};

  constructor(readonly tag: string) {}

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }
  prepend(...nodes: (FakeElement | string)[]): void {
    this.children.unshift(...nodes);
  }
  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children = nodes;
  }
  addEventListener(type: string, fn: () => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatch(type: string): void {
    this.listeners[type]?.forEach(fn => fn());
  }
  click(): void {
    this.dispatch('click');
  }
  get classList() {
    const has = (c: string) => this.className.split(' ').includes(c);
    return { add: (c: string) => this.classList.toggle(c, true), contains: has,
      toggle: (c: string, on = !has(c)) => { this.className = [...this.className.split(' ').filter(x => x && x !== c), ...(on ? [c] : [])].join(' '); } };
  }
  /** Its text and its children's, in order. */
  get text(): string {
    return this.textContent + this.children.map(n => typeof n === 'string' ? n : n.text).join('');
  }
  /** Itself and every element beneath it with the class given. */
  all(cls: string): FakeElement[] {
    const below = this.children.flatMap(n => typeof n === 'string' ? [] : n.all(cls));
    return this.classList.contains(cls) ? [this, ...below] : below;
  }
}

/** The Board view's scripts, loaded as the webview loads them, with a fake DOM; `run` evaluates in their scope. */
export function loadBoardView(): { posted: unknown[]; run: (code: string, vars?: Record<string, unknown>) => any } {
  const media = path.join(__dirname, '..', '..', 'media');
  const posted: unknown[] = [];
  const context = vm.createContext({
    acquireVsCodeApi: () => ({ postMessage: (m: unknown) => posted.push(m) }),
    document: { createElement: (tag: string) => new FakeElement(tag), getElementById: () => null, querySelectorAll: () => [] },
    window: { addEventListener: () => undefined },
    setInterval: () => 0,
  });
  for (const name of ['common.js', 'status.js', 'runs.js', 'relay.js', 'board.js']) {
    vm.runInContext(fs.readFileSync(path.join(media, name), 'utf8'), context, { filename: name });
  }
  return { posted, run: (code, vars = {}) => { Object.assign(context, vars); return vm.runInContext(code, context); } };
}
