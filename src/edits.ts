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
