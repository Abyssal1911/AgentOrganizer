import * as path from 'path';

/** True when file is dir itself or inside it; case-insensitive, as Windows paths are. */
export function isInside(file: string, dir: string): boolean {
  const rel = path.relative(dir.toLowerCase(), file.toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
