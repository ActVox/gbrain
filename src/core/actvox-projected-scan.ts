/**
 * ActVox fork patch (fork-only file): candidate selection on projected text for the entity views (entity-views.ts).
 *
 * The views read page text through pageParagraphs, which blanks protected facts and takes fences, comments and managed
 * blocks. Search chunks strip those blocks before matching (chunkers/recursive.ts). A raw `compiled_truth ~*` match in
 * SQL is therefore only a prefilter: each page must also name the entity in its projection before a scan limit or a
 * scanned count includes it, so a mention only inside a private block never changes what the caller sees.
 */
import { pageParagraphs, paragraphHeadingStacks } from './paragraphs.ts';

export const SCAN_BATCH = 200;
/** Raw prefilter rows read before a scan stops and reports truncation. */
export const SCAN_MAX_ROWS = 5000;

const WORD = '[\\p{L}\\p{N}_]';
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Postgres `~* '\m(names)\M'` as a JS RegExp, for the projected text. */
export const namesRegex = (names: string[]): RegExp =>
  new RegExp(`(?<!${WORD})(?=${WORD})(?:${names.map(escapeRegex).join('|')})(?<=${WORD})(?!${WORD})`, 'iu');

/** Heading and paragraph text of a body as the views read it. */
export const projectedLines = (body: string | null): string[] =>
  pageParagraphs(body ?? '').flatMap(p => [...paragraphHeadingStacks(p).flat(), p.text]);

/** Headings of a body as the views read it. */
export const projectedHeadings = (body: string | null): string[] =>
  pageParagraphs(body ?? '').flatMap(p => paragraphHeadingStacks(p).flat());

/**
 * Reads ordered rows in batches through `fetch(limit, offset)`. Keeps the rows `keep` accepts, in order, until it has
 * `want` rows or the rows end. `ceiling` is true when SCAN_MAX_ROWS rows were read first.
 */
export async function scanKept<T>(fetch: (limit: number, offset: number) => Promise<T[]>, keep: (row: T) => boolean, want: number): Promise<{ rows: T[]; ceiling: boolean }> {
  const rows: T[] = [];
  for (let offset = 0; offset < SCAN_MAX_ROWS; offset += SCAN_BATCH) {
    const batch = await fetch(SCAN_BATCH, offset);
    for (const r of batch) {
      if (keep(r)) rows.push(r);
      if (rows.length >= want) return { rows, ceiling: false };
    }
    if (batch.length < SCAN_BATCH) return { rows, ceiling: false };
  }
  return { rows, ceiling: true };
}
