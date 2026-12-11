import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import type * as Sdk from '@anthropic-ai/claude-agent-sdk' with { 'resolution-mode': 'import' };
import { projectSlug } from '../store';
import { describeTool } from '../timeline';
import { ChatLog } from '../transcripts';
import { applyDecision, autoApproves, pendingFor } from './flow';
import { guard, GuardContext } from './guard';
import { AgentRole, framed, handoverRequest, MESSAGE_SEPARATOR, phaseOpening, scratchDir, sessionOpening } from './protocol';
import { Decision, Delivery, isAlive, peekDecision, Pending, phaseDir, PhaseState, readControl, readState, takeDecision, writeState } from './state';

/**
 * The conductor: one background process per phase run. It delivers approved
 * messages to the director, developer and auditor sessions, saves every reply
 * under handoff/<phase>/, and waits for the owner's decision in between.
 */

interface Args {
  project: string;
  phase: string;
  runtime: string;
  model: string;
  effort: string;
  permissionMode: string;
  budgetUsd: number;
  maxDeliveries: number;
  limitTokens: number;
}

const POLL_MS = 1000;
const ROLES: AgentRole[] = ['director', 'developer', 'auditor'];

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dir = phaseDir(args.project, args.phase);
  fs.mkdirSync(dir, { recursive: true });
  const log = (line: string) => fs.appendFileSync(path.join(dir, 'conductor.log'), `${new Date().toISOString()} ${line}\n`);

  const existing = readState(dir);
  if (existing?.pid && existing.pid !== process.pid && isAlive(existing.pid)) {
    log(`another conductor (pid ${existing.pid}) runs this phase; exiting`);
    return;
  }
  const state = existing ?? startState(args, dir);
  state.pid = process.pid;
  if (state.status !== 'done') {
    state.status = 'working';
    state.activity = 'starting';
  }
  writeState(dir, state);
  ensureRoleFiles(args.project);
  excludeFromGit(args.project);

  const sdk = await import(pathToFileURL(path.join(args.runtime, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).href) as typeof Sdk;
  const conductor = new Conductor(sdk, args, dir, state, log);
  try {
    await conductor.run();
  } catch (e) {
    state.status = 'error';
    state.activity = `Error: ${e instanceof Error ? e.message : String(e)}`;
    log(state.activity);
  }
  state.pid = undefined;
  writeState(dir, state);
}

function startState(args: Args, dir: string): PhaseState {
  const brief = fs.readFileSync(path.join(dir, '000-owner.md'), 'utf8');
  return {
    version: 1, phase: args.phase, project: args.project,
    status: 'working', activity: 'starting',
    startedAt: Date.now(), updatedAt: Date.now(),
    current: {}, sessions: [], counter: 0, deliveries: 0, costUsd: 0,
    delivery: {
      from: 'owner', to: 'director', text: phaseOpening(args.phase, brief), newSession: true,
      file: projectRelative(args.project, path.join(dir, '000-owner.md')),
    },
  };
}

class Conductor {
  private readonly guards: Record<AgentRole, GuardContext>;

  constructor(
    private readonly sdk: typeof Sdk,
    private readonly args: Args,
    private readonly dir: string,
    private readonly state: PhaseState,
    private readonly log: (line: string) => void,
  ) {
    const scratch = scratchDir(args.project, args.phase);
    fs.mkdirSync(scratch, { recursive: true });
    const memory = path.join(projectsRoot(), projectSlug(args.project), 'memory');
    this.guards = Object.fromEntries(ROLES.map(role => [role, { role, project: args.project, scratch, memory }])) as Record<AgentRole, GuardContext>;
  }

  async run(): Promise<void> {
    const s = this.state;
    while (s.status !== 'done' && s.status !== 'stopped') {
      if (s.delivery) {
        const limit = this.overLimit();
        if (limit) {
          this.update('stopped', limit);
          return;
        }
        try {
          await this.deliver(s.delivery);
          s.delivery = undefined;
        } catch (e) {
          if (!(e instanceof StoppedError)) {
            throw e;
          }
          this.stoppedMidTurn(e);
        }
      } else if (s.pending) {
        const pending = s.pending;
        const decision = await this.nextDecision(pending);
        const outcome = applyDecision(pending, decision);
        s.pending = undefined;
        if ('end' in outcome) {
          this.update(outcome.end, outcome.end === 'done' ? 'phase finished' : 'stopped by the owner');
          return;
        }
        s.delivery = outcome.delivery;
        writeState(this.dir, s);
      } else {
        this.update('stopped', 'nothing to do');
        return;
      }
    }
  }

  /**
   * The owner stopped a session mid-turn. With a message to send instead,
   * that goes next; otherwise the run stops and, on resume, waits for the
   * owner to say what that role should do (the message is not re-sent).
   */
  private stoppedMidTurn(e: StoppedError): void {
    const s = this.state;
    if (e.sessionId && s.current[e.role] !== e.sessionId) {
      s.current[e.role] = e.sessionId;
      s.sessions.push({ role: e.role, id: e.sessionId, startedAt: Date.now() });
    }
    s.delivery = undefined;
    this.refreshCost();
    this.log(e.message);
    if (e.instead) {
      s.delivery = { from: 'owner', to: e.instead.to ?? e.role, text: e.instead.text ?? '', newSession: false };
      this.update('working', `the owner's message goes to the ${s.delivery.to}`);
      return;
    }
    s.counter++;
    s.pending = {
      id: s.counter, from: e.role, to: 'owner', newSession: false, phaseDone: false, file: '',
      text: `The ${e.role} was stopped mid-turn. Write what it should do next and send it to the ${e.role}.`, note: '',
    };
    this.update('stopped', e.message);
  }

  private overLimit(): string | undefined {
    const s = this.state;
    if (s.costUsd >= this.args.budgetUsd) {
      return `Budget reached: about $${s.costUsd.toFixed(2)} of $${this.args.budgetUsd}. Raise the phase budget in settings and resume.`;
    }
    if (s.deliveries >= this.args.maxDeliveries) {
      return `${s.deliveries} messages delivered, the limit for one phase. Raise it in settings and resume.`;
    }
    return undefined;
  }

  private async deliver(d: Delivery): Promise<void> {
    const s = this.state;
    const role = d.to;
    const message = framed(d.from, d.text, d.file);
    if (d.from === 'owner' && !d.file) {
      this.save('owner', d.text);
    }
    let session = d.newSession ? undefined : s.current[role];
    let handover = '';
    if (session && this.contextOf(session) > this.args.limitTokens) {
      this.update('working', `${role} is writing a handover note`);
      const note = await this.turn(role, handoverRequest(role, this.contextOf(session)), session);
      this.save(`${role}-handover`, note.reply);
      handover = note.reply;
      session = undefined;
    }
    const prompt = session
      ? message
      : `${sessionOpening(role, s.phase, this.args.project, readRoleFile(this.args.project, role), handover)}${MESSAGE_SEPARATOR}${message}`;
    this.update('working', `${role} is working`);
    const { reply, sessionId } = await this.turn(role, prompt, session);
    s.deliveries++;
    if (s.current[role] !== sessionId) {
      s.current[role] = sessionId;
      s.sessions.push({ role, id: sessionId, startedAt: Date.now() });
    }
    const file = this.save(role, reply);
    s.pending = pendingFor(s.counter, role, reply, file);
    this.refreshCost();
    writeState(this.dir, s);
  }

  /** One query to a role's session; returns its final reply. */
  private async turn(role: AgentRole, prompt: string, resume: string | undefined): Promise<{ reply: string; sessionId: string }> {
    const abort = new AbortController();
    let stop: Decision | undefined;
    const stopWatch = setInterval(() => {
      const d = peekDecision(this.dir);
      if (d?.action === 'stop' || d?.interrupt) {
        takeDecision(this.dir);
        stop = d;
        this.log(`owner stopped the ${role} mid-turn`);
        abort.abort();
      }
    }, POLL_MS);
    const ctx = this.guards[role];
    const options: Sdk.Options = {
      cwd: this.args.project,
      resume,
      model: readControl(this.dir).models[role] || this.args.model,
      effort: this.args.effort as Sdk.Options['effort'],
      permissionMode: this.args.permissionMode as Sdk.PermissionMode,
      allowDangerouslySkipPermissions: this.args.permissionMode === 'bypassPermissions',
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      additionalDirectories: [ctx.scratch],
      abortController: abort,
      hooks: {
        PreToolUse: [{
          hooks: [async input => {
            const i = input as Sdk.PreToolUseHookInput;
            const reason = guard(ctx, i.tool_name, (i.tool_input ?? {}) as Record<string, unknown>);
            if (!reason) {
              return {};
            }
            this.log(`denied ${role} ${i.tool_name}: ${reason}`);
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } };
          }],
        }],
      },
      stderr: line => this.log(`[${role} stderr] ${line.trimEnd()}`),
    };
    let sessionId = resume ?? '';
    let lastActivity = 0;
    try {
      for await (const m of this.sdk.query({ prompt, options })) {
        if (m.type === 'system' && m.subtype === 'init') {
          sessionId = m.session_id;
          this.log(`${role} session ${sessionId} (credential: ${m.apiKeySource}, model: ${m.model}, permissions: ${m.permissionMode})`);
          if (m.apiKeySource !== 'ANTHROPIC_API_KEY') {
            abort.abort();
            throw new Error(`billing would not go to your Anthropic API key (credential source: ${m.apiKeySource}), so nothing was run`);
          }
        } else if (m.type === 'assistant' && Date.now() - lastActivity > 2000) {
          const tool = m.message.content.find(c => c.type === 'tool_use');
          if (tool && tool.type === 'tool_use') {
            lastActivity = Date.now();
            this.update('working', `${role}: ${tool.name} ${describeTool(tool.input)}`.trimEnd());
          }
        } else if (m.type === 'result') {
          if (m.subtype !== 'success' || m.is_error) {
            const detail = m.subtype === 'success' ? m.result : m.subtype;
            throw new Error(`the ${role} session failed: ${detail}`);
          }
          return { reply: m.result, sessionId: m.session_id };
        }
      }
    } finally {
      clearInterval(stopWatch);
    }
    if (abort.signal.aborted) {
      throw new StoppedError(role, sessionId, stop?.interrupt ? stop : undefined);
    }
    throw new Error(`the ${role} session ended without a result`);
  }

  /** The owner's decision on a pending message, or an automatic send in auto mode. */
  private async nextDecision(p: Pending): Promise<Decision> {
    let announced = false;
    for (;;) {
      if (autoApproves(p, readControl(this.dir))) {
        this.log(`auto-approved: ${p.from} to ${p.to}`);
        return { pendingId: p.id, action: 'send' };
      }
      if (!announced) {
        this.update('waiting', p.to === 'owner' ? 'waiting for your answer' : 'waiting for your approval');
        announced = true;
      }
      const decision = takeDecision(this.dir);
      if (decision && (decision.pendingId === p.id || decision.interrupt)) {
        return decision;
      }
      await new Promise(r => setTimeout(r, POLL_MS));
    }
  }

  /** Saves a message as the next numbered file; returns its path relative to the project. */
  private save(kind: string, text: string): string {
    this.state.counter++;
    const name = `${String(this.state.counter).padStart(3, '0')}-${kind}.md`;
    fs.writeFileSync(path.join(this.dir, name), text);
    return projectRelative(this.args.project, path.join(this.dir, name));
  }

  private transcript(id: string): ChatLog {
    const log = new ChatLog(path.join(projectsRoot(), projectSlug(this.args.project), `${id}.jsonl`), id);
    log.update();
    return log;
  }

  private contextOf(id: string): number {
    return this.transcript(id).stats.contextNow;
  }

  private refreshCost(): void {
    this.state.costUsd = this.state.sessions.reduce((sum, ref) => sum + this.transcript(ref.id).stats.costUsd, 0);
  }

  private update(status: PhaseState['status'], activity: string): void {
    this.state.status = status;
    this.state.activity = activity;
    writeState(this.dir, this.state);
  }
}

/** The owner stopped a session mid-turn, possibly with a message to send instead. */
class StoppedError extends Error {
  constructor(readonly role: AgentRole, readonly sessionId: string, readonly instead?: Decision) {
    super(`stopped by the owner while the ${role} was working`);
  }
}

const ROLE_FILE_HEADER = `<!--
The owner's notes for this role, added to every new session of it.
Write project-specific rules here (how to review, what to flag, test commands).
Text inside these comment markers is ignored.
-->
`;

function roleFile(project: string, role: AgentRole): string {
  return path.join(project, 'handoff', 'roles', `${role}.md`);
}

function ensureRoleFiles(project: string): void {
  for (const role of ROLES) {
    const file = roleFile(project, role);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, ROLE_FILE_HEADER);
    }
  }
}

function readRoleFile(project: string, role: AgentRole): string {
  try {
    return fs.readFileSync(roleFile(project, role), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  } catch {
    return '';
  }
}

/** Keeps handoff/ out of git status without touching the project's .gitignore. */
function excludeFromGit(project: string): void {
  const exclude = path.join(project, '.git', 'info', 'exclude');
  if (!fs.existsSync(path.dirname(exclude))) {
    return;
  }
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  if (!/^\/?handoff\/?$/m.test(current)) {
    fs.appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}/handoff/\n`);
  }
}

/** A path as agents see it in messages: relative to the project, with forward slashes. */
function projectRelative(project: string, file: string): string {
  return path.relative(project, file).replace(/\\/g, '/');
}

function projectsRoot(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

function parseArgs(argv: string[]): Args {
  const get = (name: string, fallback?: string): string => {
    const i = argv.indexOf(`--${name}`);
    const value = i >= 0 ? argv[i + 1] : fallback;
    if (value === undefined) {
      throw new Error(`missing --${name}`);
    }
    return value;
  };
  return {
    project: path.resolve(get('project')),
    phase: get('phase'),
    runtime: get('runtime'),
    model: get('model', 'claude-opus-5-5'),
    effort: get('effort', 'high'),
    permissionMode: get('permission-mode', 'auto'),
    budgetUsd: Number(get('budget-usd', '50')),
    maxDeliveries: Number(get('max-deliveries', '60')),
    limitTokens: Number(get('limit-tokens', '250000')),
  };
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
