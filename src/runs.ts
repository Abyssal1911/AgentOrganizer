import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentRole } from './conductor/protocol';
import { conductorEnv } from './conductor/env';
import { Decision, isAlive, listRuns, peekDecision, phaseDir, PhaseState, readState, safePhase, writeDecision } from './conductor/state';

const KEY_SECRET = 'agentOrganizer.anthropicApiKey';
/** The Agent SDK version the conductor is built against. */
const SDK_VERSION = '0.3.341';

export interface RunView extends PhaseState {
  /** The conductor process is running. */
  alive: boolean;
}

/** Starts, resumes and stops conductor runs, and relays the owner's decisions. */
export class Runs {
  private installing?: Promise<string>;

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  list(project: string | undefined): RunView[] {
    return project ? listRuns(project).map(r => ({ ...r, alive: isAlive(r.pid) })) : [];
  }

  async hasKey(): Promise<boolean> {
    return !!(await this.ctx.secrets.get(KEY_SECRET));
  }

  async setKey(): Promise<void> {
    const key = await vscode.window.showInputBox({
      title: 'Anthropic API key for the conductor',
      prompt: 'Stored in VS Code\'s secret storage and passed only to the conductor process.',
      password: true,
      ignoreFocusOut: true,
      validateInput: v => (v.trim().startsWith('sk-ant-') ? undefined : 'An Anthropic API key starts with sk-ant-'),
    });
    if (key) {
      await this.ctx.secrets.store(KEY_SECRET, key.trim());
      void vscode.window.showInformationMessage('Anthropic API key saved.');
    }
  }

  /** Returns the phase's folder name once its run is launched. */
  async start(project: string, phaseName: string, brief: string): Promise<string | undefined> {
    const phase = safePhase(phaseName);
    const dir = phaseDir(project, phase);
    if (readState(dir)) {
      void vscode.window.showWarningMessage(`Phase ${phase} has already run in this project. Resume it, or pick another name.`);
      return undefined;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '000-owner.md'), brief);
    return (await this.launch(project, phase)) ? phase : undefined;
  }

  async resume(project: string, phase: string): Promise<void> {
    // A stop left from when the conductor was not running would end the resumed
    // run at once; any other decision is what the resumed run should act on.
    const dir = phaseDir(project, phase);
    if (peekDecision(dir)?.action === 'stop') {
      fs.rmSync(path.join(dir, 'decision.json'), { force: true });
    }
    await this.launch(project, phase);
  }

  /** Stops the run: mid-turn the session is interrupted, otherwise the conductor exits. */
  stop(project: string, phase: string): void {
    const state = readState(phaseDir(project, phase));
    writeDecision(phaseDir(project, phase), { pendingId: state?.pending?.id ?? -1, action: 'stop' });
  }

  decide(project: string, phase: string, decision: Decision): void {
    writeDecision(phaseDir(project, phase), decision);
  }

  /** Starts the conductor process; false when it could not be started. */
  private async launch(project: string, phase: string): Promise<boolean> {
    const key = await this.ctx.secrets.get(KEY_SECRET);
    if (!key) {
      void vscode.window.showWarningMessage('Set your Anthropic API key first (Agent Organizer: Set Anthropic API Key).');
      return false;
    }
    let runtime: string;
    try {
      runtime = await this.runtime();
    } catch (e) {
      void vscode.window.showErrorMessage(`Could not install the Agent SDK: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
    const config = vscode.workspace.getConfiguration('agentOrganizer');
    const args = [
      this.ctx.asAbsolutePath(path.join('out', 'src', 'conductor', 'main.js')),
      '--project', project,
      '--phase', phase,
      '--runtime', runtime,
      '--model', config.get('model', 'claude-opus-5-5'),
      '--effort', config.get('effort', 'high'),
      '--permission-mode', config.get('permissionMode', 'auto'),
      '--budget-usd', String(config.get('phaseBudgetUsd', 50)),
      '--max-deliveries', String(config.get('maxMessagesPerPhase', 60)),
      '--limit-tokens', String(config.get('limitTokens', 250000)),
    ];
    // VS Code's own runtime runs the conductor as plain Node, detached so it
    // outlives this window.
    const child = spawn(process.execPath, args, {
      cwd: project,
      env: conductorEnv(key),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  }

  /** The folder holding the Agent SDK, installed with npm on first use. */
  private runtime(): Promise<string> {
    const dir = path.join(this.ctx.globalStorageUri.fsPath, `runtime-${SDK_VERSION}`);
    if (fs.existsSync(path.join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'))) {
      return Promise.resolve(dir);
    }
    this.installing ??= Promise.resolve(vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Agent Organizer: installing the Claude Agent SDK (about 300 MB, once)' },
      () => npmInstall(dir, `@anthropic-ai/claude-agent-sdk@${SDK_VERSION}`),
    )).then(() => dir).finally(() => {
      this.installing = undefined;
    });
    return this.installing;
  }
}

function npmInstall(dir: string, pkg: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "private": true }\n');
  return new Promise((resolve, reject) => {
    // npm is a .cmd script on Windows, which needs a shell.
    const child = spawn('npm', ['install', '--no-audit', '--no-fund', pkg], { cwd: dir, shell: true, windowsHide: true });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(output.trim().split('\n').slice(-3).join(' ') || `npm exited with ${code}`))));
  });
}

export function isAgentRole(v: unknown): v is AgentRole {
  return v === 'director' || v === 'developer' || v === 'auditor';
}
