import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { handoverLimits } from './limits';
import { excludeHandoffFromGit } from './phase';
import { listedProjects, projectSlug } from '../store';
import { Conflict, FileChange, hookCommands, hookLibrary, ruleConflicts, ruleFiles, SETTINGS_FILE as SETTINGS, templateChanges, withHooks, writeChanges } from './install';

/**
 * "Agent Organizer: Set up project for phase relay": copies the templates and
 * hook scripts into the project, installs the hooks once the owner has seen
 * the change, and lists project rules that conflict with delegated approval
 * without changing them.
 */
export async function setUpRelay(ctx: vscode.ExtensionContext, projectsRoot: string, project?: string): Promise<void> {
  project ??= await pickProject();
  if (!project) {
    return;
  }
  const config = vscode.workspace.getConfiguration('agentOrganizer');
  const defaults = { stepHours: config.get<number>('stepHours', 3), stepsPerRun: config.get<number>('stepsPerRun', 3) };
  const templates = templateChanges(ctx.asAbsolutePath('templates'), project, defaults);
  const edited = templates.filter(t => t.state === 'changed');
  let keep = new Set<string>();
  if (edited.length) {
    const answer = await vscode.window.showWarningMessage(
      `${edited.length} template file(s) in the project differ from the organizer's version.`,
      { modal: true, detail: `${edited.map(t => t.file).join('\n')}\n\nReplace them, or keep yours?` },
      'Replace', 'Keep mine',
    );
    if (!answer) {
      return;
    }
    if (answer === 'Keep mine') {
      keep = new Set(edited.map(t => t.file));
    }
  }
  const folders = listedProjects(projectsRoot, config.get<string[]>('projectFolders', [])).map(p => p.path);
  const files = [...templates, ...hookLibrary(ctx.asAbsolutePath(path.join('out', 'src')), project, folders)]
    .filter(c => c.state !== 'same' && !keep.has(c.file));
  writeChanges(project, files);
  excludeHandoffFromGit(project);

  const hooks = await installHooks(project);
  const memory = path.join(projectsRoot, projectSlug(project), 'memory');
  const conflicts = ruleConflicts(ruleFiles(project, memory), project);
  const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: report(project, files, [...keep], hooks, conflicts) });
  await vscode.window.showTextDocument(doc, { preview: true });
}

async function pickProject(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 1) {
    return folders[0].uri.fsPath;
  }
  if (folders.length) {
    return (await vscode.window.showQuickPick(folders.map(f => ({ label: f.name, description: f.uri.fsPath })), { title: 'Project to set up for phase relay' }))?.description;
  }
  return (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Set up for phase relay' }))?.[0]?.fsPath;
}

/** Shows the owner the settings change; returns what happened, for the report. */
async function installHooks(project: string): Promise<string> {
  const file = path.join(project, SETTINGS);
  let current: Record<string, any> = {};
  if (fs.existsSync(file)) {
    try {
      current = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return `Hooks not installed: ${SETTINGS} is not valid JSON. Fix it and run the setup again.`;
    }
  }
  const config = vscode.workspace.getConfiguration('agentOrganizer');
  const limits = handoverLimits(config);
  const commands = hookCommands(project, limits);
  const next = withHooks(current, commands);
  if (JSON.stringify(next) === JSON.stringify(current)) {
    return 'Hooks: already installed.';
  }
  const answer = await vscode.window.showInformationMessage(
    `Install the phase relay's hooks in ${SETTINGS}?`,
    {
      modal: true,
      detail: `Before every tool call (${commands.pre}):\nin relay chats, blocks git push, pull, merge, rebase, clean, reset --hard, branch deletion, checkout -- . and restore ., edits of the organizer, git's files and other phases' handoff, and project edits by the director or auditor; while the relay is stopped for you (a time or cost cap), the director's messages to other chats.\n\n`
        + `After every tool call (${commands.post}):\ntells a relay chat, once, that the relay is stopped for you.\n\n`
        + `When a chat stops (${commands.stop}):\ntells a relay chat past its hand-over limit (director ${limits.director / 1000}k, developer ${limits.developer / 1000}k, auditor ${limits.auditor / 1000}k tokens) to hand over, and again at each further 100k.\n\n`
        + 'Your other chats and the rest of the file are left as they are.',
    },
    'Install',
  );
  if (answer !== 'Install') {
    return 'Hooks: not installed (you skipped them). The rules then rely on the role texts alone.';
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  const node = spawnSync('node', ['--version'], { shell: true, windowsHide: true });
  return node.status === 0
    ? `Hooks: installed in ${SETTINGS}.`
    : `Hooks: installed in ${SETTINGS}, but \`node\` was not found on PATH. Install Node.js, or the hooks cannot run.`;
}

function report(project: string, files: FileChange[], kept: string[], hooks: string, conflicts: Conflict[]): string {
  const lines = [
    `# Phase relay set up in ${path.basename(project)}`,
    '',
    files.length ? `Written: ${files.filter(f => !f.file.includes('/lib/')).map(f => `\`${f.file}\``).join(', ') || 'the hook scripts'}.` : 'All files were up to date.',
    ...(kept.length ? [`Kept your versions of: ${kept.map(f => `\`${f}\``).join(', ')}.`] : []),
    hooks,
    '`handoff/` is kept out of git status (`.git/info/exclude`).',
    '',
    'Start a phase: **Copy director prompt** at the top of the Agent Organizer, then paste it into a new chat in this project.',
    '',
    '## Project rules that conflict with the relay',
  ];
  const approval = conflicts.filter(c => c.kind === 'approval');
  const role = conflicts.filter(c => c.kind === 'role');
  if (!conflicts.length) {
    lines.push('', 'None found.');
  }
  if (approval.length) {
    lines.push(
      '',
      'These lines make the developer wait for your own approval. In a relay, the director approves plans and reports',
      'when an approved charter grants it (phase rules, rule 1), so a developer following these would stall.',
      'Nothing was changed. If you want the relay to run, add a line to the project\'s rules such as:',
      '"In a phase relay, the director\'s approval under an approved charter counts as mine."',
      '',
      ...approval.map(c => `- \`${c.file}:${c.line}\`: ${c.text}`),
    );
  }
  if (role.length) {
    lines.push(
      '',
      'These lines give you a job the relay\'s chats do themselves: deciding within the charter, opening fresh chats,',
      'carrying messages between chats. Memory notes load into every chat, relay chats included, so a director',
      'following these would stop for you where the relay runs on. Nothing was changed. If you want the relay to run,',
      'add to each such note: "Not in a phase relay: there the charter and the relay texts decide."',
      '',
      ...role.map(c => `- \`${c.file}:${c.line}\`: ${c.text}`),
    );
  }
  return lines.join('\n') + '\n';
}
