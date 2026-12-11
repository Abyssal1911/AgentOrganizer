import * as path from 'path';
import { isInside } from './paths';

/** One Edit/Write result's effect on a project file. */
export interface FileEdit {
  /** Path relative to the project, with forward slashes. */
  file: string;
  added: number;
  removed: number;
}

/**
 * Lines added and removed by an Edit or Write tool result, from its
 * structuredPatch, or the content of a created file. Undefined for other
 * tools and for files outside the project (probes, memory notes).
 */
export function editOf(toolUseResult: any, cwd: string): FileEdit | undefined {
  const file = typeof toolUseResult?.filePath === 'string' ? toolUseResult.filePath : '';
  if (!file || !isInside(file, cwd)) {
    return undefined;
  }
  let added = 0;
  let removed = 0;
  const patch = toolUseResult.structuredPatch;
  if (Array.isArray(patch) && patch.length) {
    for (const hunk of patch) {
      for (const line of hunk?.lines ?? []) {
        if (line.startsWith('+')) {
          added++;
        } else if (line.startsWith('-')) {
          removed++;
        }
      }
    }
  } else if (toolUseResult.type === 'create' && typeof toolUseResult.content === 'string') {
    const content: string = toolUseResult.content;
    added = content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
  } else {
    return undefined;
  }
  return { file: path.relative(cwd, file).replace(/\\/g, '/'), added, removed };
}

/** The file's text before and after an edit, for a diff view. */
export function beforeAfter(t: any): { before: string; after: string } | undefined {
  if (typeof t?.originalFile === 'string' || t?.type === 'create') {
    const before: string = t.originalFile ?? '';
    if (typeof t.content === 'string') {
      return { before, after: t.content };
    }
    if (typeof t.oldString === 'string' && typeof t.newString === 'string') {
      const after = t.replaceAll
        ? before.split(t.oldString).join(t.newString)
        : replaceFirst(before, t.oldString, t.newString);
      return { before, after };
    }
  }
  // Only the changed hunks are known: show those.
  if (Array.isArray(t?.structuredPatch) && t.structuredPatch.length) {
    const before: string[] = [];
    const after: string[] = [];
    for (const hunk of t.structuredPatch) {
      for (const line of hunk?.lines ?? []) {
        const text = line.slice(1);
        if (!line.startsWith('+')) {
          before.push(text);
        }
        if (!line.startsWith('-')) {
          after.push(text);
        }
      }
      before.push('...');
      after.push('...');
    }
    return { before: before.join('\n'), after: after.join('\n') };
  }
  return undefined;
}

function replaceFirst(text: string, find: string, replacement: string): string {
  const i = text.indexOf(find);
  return i < 0 ? text : text.slice(0, i) + replacement + text.slice(i + find.length);
}
