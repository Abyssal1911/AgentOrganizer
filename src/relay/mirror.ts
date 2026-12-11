import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { excludeHandoffFromGit, phaseFolder } from './phase';
import { RelayEntry } from './view';

const INDEX = 'relay-index.json';

interface Index {
  /** Message key to its file name and a hash of what was written. */
  files: Record<string, { name: string; hash: string }>;
}

/**
 * Mirrors relay messages into handoff/<phase>/NNN-<from>-<to>.md, so the
 * auditor reads files instead of chats and the owner keeps a record. Each
 * message gets its number once; a replaced or cancelled message is rewritten
 * in place. Returns each message's file, relative to the project.
 */
export function mirror(project: string, entries: RelayEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  const byPhase = new Map<string, RelayEntry[]>();
  for (const e of entries) {
    byPhase.set(e.phase, [...(byPhase.get(e.phase) ?? []), e]);
  }
  for (const [phase, list] of byPhase) {
    const folder = phaseFolder(phase);
    const dir = path.join(project, 'handoff', folder);
    const indexFile = path.join(dir, INDEX);
    const index = readIndex(indexFile);
    let next = nextNumber(dir);
    let changed = false;
    for (const e of list) {
      const content = render(e);
      const hash = createHash('sha1').update(content).digest('hex');
      let entry = index.files[e.message.key];
      if (!entry) {
        entry = { name: `${String(next++).padStart(3, '0')}-${slug(e.from.role)}-${slug(e.to.role)}.md`, hash: '' };
        index.files[e.message.key] = entry;
      }
      if (entry.hash !== hash) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, entry.name), content);
        entry.hash = hash;
        changed = true;
      }
      out.set(e.message.key, `handoff/${folder}/${entry.name}`);
    }
    if (changed) {
      fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
      excludeHandoffFromGit(project);
    }
  }
  return out;
}

function render(e: RelayEntry): string {
  const m = e.message;
  const link = (id?: string) => (id ? ` (agent-host-session://ahp-session/${id})` : '');
  const note = [
    `Mirrored by the Agent Organizer${m.cancelled ? '; the sender cancelled this message before it was read' : ''}.`,
    `From: ${e.from.title}${link(e.from.chatId)}`,
    `To: ${e.to.title}${link(e.to.chatId)}${m.kind === 'create' ? ', as the first message of a new chat' : ''}`,
    `Sent: ${new Date(m.at).toISOString()}`,
  ];
  return `<!--\n${note.join('\n')}\n-->\n\n${m.text.trim()}\n`;
}

function readIndex(file: string): Index {
  try {
    const index = JSON.parse(fs.readFileSync(file, 'utf8')) as Index;
    return index.files ? index : { files: {} };
  } catch {
    return { files: {} };
  }
}

/** After the highest numbered file in the folder, whoever wrote it. */
function nextNumber(dir: string): number {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 1;
  }
  return names.reduce((n, name) => Math.max(n, Number(/^(\d{3})-/.exec(name)?.[1] ?? 0) + 1), 1);
}

function slug(role: string): string {
  return role.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}
