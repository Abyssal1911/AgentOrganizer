import * as fs from 'fs';

/**
 * Reads a JSON-lines file incrementally: each read() returns only the rows
 * appended since the previous one. A trailing incomplete line waits for more.
 */
export class JsonlTail {
  private offset = 0;
  private partial = '';

  constructor(readonly file: string) {}

  /**
   * New rows, or undefined when nothing changed. reset is true when the file
   * shrank (it was rewritten), so earlier rows no longer apply.
   */
  read(): { reset: boolean; rows: any[] } | undefined {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return undefined;
    }
    const reset = size < this.offset;
    if (reset) {
      this.offset = 0;
      this.partial = '';
    }
    if (size === this.offset) {
      return reset ? { reset, rows: [] } : undefined;
    }
    const fd = fs.openSync(this.file, 'r');
    try {
      const buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset = size;
      return { reset, rows: this.parse(buf.toString('utf8')) };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Parses raw text that follows what was parsed before. */
  parse(text: string): any[] {
    const lines = (this.partial + text).split('\n');
    this.partial = lines.pop() ?? '';
    const rows: any[] = [];
    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      try {
        rows.push(JSON.parse(line));
      } catch {
        // A corrupt line is skipped.
      }
    }
    return rows;
  }
}
