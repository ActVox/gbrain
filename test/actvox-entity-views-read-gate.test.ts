/**
 * ActVox fork patch: find_conflicts and entity_timeline read pages through the page gate search applies
 * (search/sql-ranking.ts buildVisibilityClause): a page marked in needs_rederive, a page below the caller's read floor
 * (token floor or trust.read_policy=filter) and a page in an archived source never contribute, while a visible page
 * still does. Before the patch both views used a weaker gate, so a client could read text from pages search hides.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import type { BrainEngine } from '../src/core/engine.ts';
import { operationsByName } from '../src/core/operations.ts';
import { READ_POLICY_KEY } from '../src/core/eligibility/policy.ts';
import { localCtx, newSource, page, putPage } from './helpers/pinned-questions-fixture.ts';

const ENTITY = 'companies/acme-example';
let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 120_000);

afterAll(async () => {
  await engine?.disconnect();
}, 60_000);

async function pageId(e: BrainEngine, sourceId: string, slug: string): Promise<number> {
  const [row] = await e.executeRaw<{ id: number }>('SELECT id FROM pages WHERE source_id = $1 AND slug = $2', [sourceId, slug]);
  return Number(row!.id);
}

/** Entity page (Lisbon), a visible note (Porto), and a note (`city`) the test hides; each note has a timeline row. */
async function seed(e: BrainEngine, hiddenSlug: string, city: string): Promise<{ sourceId: string; hiddenId: number }> {
  const sourceId = await newSource(e);
  await putPage(e, sourceId, ENTITY, page('company', 'Acme example', 'Acme example builds widgets in Lisbon.', 'date: 2024-01-10\n'));
  await putPage(e, sourceId, 'notes/acme-example-press', page('note', 'Press note', 'Acme example builds widgets in Porto.', 'date: 2026-03-01\n'));
  await putPage(e, sourceId, hiddenSlug, page('note', 'Hidden note', `Acme example builds widgets in ${city}.`, 'date: 2026-04-01\n'));
  const visibleId = await pageId(e, sourceId, 'notes/acme-example-press');
  const hiddenId = await pageId(e, sourceId, hiddenSlug);
  await e.executeRaw(`INSERT INTO timeline_entries (page_id, date, source, summary, detail) VALUES ($1, '2026-03-01', 'test', 'Acme example opened the Porto plant', '')`, [visibleId]);
  return { sourceId, hiddenId };
}

async function addHiddenTimelineRow(e: BrainEngine, hiddenId: number, city: string): Promise<void> {
  await e.executeRaw(`INSERT INTO timeline_entries (page_id, date, source, summary, detail) VALUES ($1, '2026-04-01', 'test', $2, '')`,
    [hiddenId, `Acme example opened the ${city} plant`]);
}

type Ctx = ReturnType<typeof localCtx>;
const views = async (ctx: Ctx) => {
  const conflicts = await operationsByName.find_conflicts!.handler(ctx, { slug: ENTITY }) as Record<string, any>;
  const timeline = await operationsByName.entity_timeline!.handler(ctx, { slug: ENTITY }) as Record<string, any>;
  const values = (conflicts.conflicts as Array<{ attribute: string; values: Array<{ value: string }> }>)
    .find(c => c.attribute === 'builds widgets in')?.values.map(v => v.value).sort() ?? [];
  return { conflicts, timeline, values, timelineText: JSON.stringify(timeline.events) };
};

describe('ActVox fork patch: entity views read gate', () => {
  test('a page marked in needs_rederive never contributes; a visible page still does', async () => {
    const { sourceId, hiddenId } = await seed(engine, 'notes/acme-example-rederive', 'Braga');
    await addHiddenTimelineRow(engine, hiddenId, 'Braga');
    const ctx = localCtx(engine, sourceId);
    const before = await views(ctx);
    expect(before.values).toEqual(['Braga', 'Lisbon', 'Porto']);
    expect(before.timelineText).toContain('Braga');

    await engine.executeRaw(`INSERT INTO needs_rederive (derived_table, derived_id, source_id, reason) VALUES ('pages', $1, $2, 'test')`, [String(hiddenId), sourceId]);
    const after = await views(ctx);
    expect(after.values).toEqual(['Lisbon', 'Porto']);
    expect(JSON.stringify(after.conflicts)).not.toContain('Braga');
    expect(after.timelineText).not.toContain('Braga');
    expect(after.timelineText).toContain('Porto');
  }, 60_000);

  test('a page below the connection floor never contributes; a visible page still does', async () => {
    const { sourceId, hiddenId } = await seed(engine, 'notes/acme-example-untrusted', 'Faro');
    await engine.executeRaw(`UPDATE pages SET trust_tier = 'external_untrusted' WHERE id = $1`, [hiddenId]);
    await addHiddenTimelineRow(engine, hiddenId, 'Faro');
    const open = await views(localCtx(engine, sourceId));
    expect(open.values).toEqual(['Faro', 'Lisbon', 'Porto']);
    expect(open.timelineText).toContain('Faro');

    const floored = await views({ ...localCtx(engine, sourceId), auth: { minTrust: 'unknown' } } as never);
    expect(floored.values).toEqual(['Lisbon', 'Porto']);
    expect(JSON.stringify(floored.conflicts)).not.toContain('Faro');
    expect(floored.timelineText).not.toContain('Faro');
    expect(floored.timelineText).toContain('Porto');
  }, 60_000);

  test('trust.read_policy=filter hides an external_untrusted page from both views', async () => {
    const { sourceId, hiddenId } = await seed(engine, 'notes/acme-example-filtered', 'Evora');
    await engine.executeRaw(`UPDATE pages SET trust_tier = 'external_untrusted' WHERE id = $1`, [hiddenId]);
    await addHiddenTimelineRow(engine, hiddenId, 'Evora');
    await engine.setConfig(READ_POLICY_KEY, 'filter');
    try {
      const filtered = await views(localCtx(engine, sourceId));
      expect(filtered.values).toEqual(['Lisbon', 'Porto']);
      expect(filtered.timelineText).not.toContain('Evora');
      expect(filtered.timelineText).toContain('Porto');
    } finally {
      await engine.unsetConfig(READ_POLICY_KEY);
    }
  }, 60_000);

  test('an archived source contributes nothing', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-archived', 'Sines');
    await engine.executeRaw('UPDATE sources SET archived = true WHERE id = $1', [sourceId]);
    const archived = await views(localCtx(engine, sourceId));
    expect(archived.conflicts).toMatchObject({ found: false, conflicts: [] });
    expect(archived.timeline).toMatchObject({ found: false, events: [] });
  }, 60_000);
});
