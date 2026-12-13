/**
 * ActVox fork patch: find_conflicts and entity_timeline read pages through the page gate search applies
 * (search/sql-ranking.ts buildVisibilityClause): a page marked in needs_rederive, a page below the caller's read floor
 * (token floor or trust.read_policy=filter) and a page in an archived source never contribute, while a visible page
 * still does. Before the patch both views used a weaker gate, so a client could read text from pages search hides.
 * Facts in an archived source never resolve or contribute, and a timeline row whose event page fails that page gate,
 * or a timeline row below the floor, never contributes.
 * The page gate also carries search's served-text projection check (a page whose projection is not served) and, for
 * remote callers, the safe-chunk fence (a page chunked before SAFE_FENCE_CHUNKER_VERSION). A fact citation names its
 * provenance page only when that page passes the page gate, as the search facts arm names a page only when readable.
 * Candidate pages are picked on the projected text (protected facts and takes fences blanked), as search chunks strip
 * those blocks before matching, so a mention only inside a private block never moves scanned counts or a scan limit.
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
  test('facts in an archived source never resolve the entity or reach either view', async () => {
    const sourceId = await newSource(engine);
    const slug = 'companies/factonly-example';
    for (const [city, day] of [['Lisbon', '2026-01-05'], ['Porto', '2026-02-05']] as const) {
      await engine.executeRaw(`INSERT INTO facts (source_id, entity_slug, fact, kind, source, visibility, confidence, valid_from)
        VALUES ($1, $2, $3, 'fact', 'test', 'world', 1, $4::date)`, [sourceId, slug, `Factonly example builds widgets in ${city}`, day]);
    }
    const read = async () => {
      const ctx = localCtx(engine, sourceId);
      const conflicts = await operationsByName.find_conflicts!.handler(ctx, { slug }) as Record<string, any>;
      const timeline = await operationsByName.entity_timeline!.handler(ctx, { slug }) as Record<string, any>;
      return { conflicts, timeline, text: JSON.stringify([conflicts, timeline]) };
    };
    const live = await read();
    expect(live.conflicts.found).toBe(true);
    expect(live.timeline.found).toBe(true);
    expect(live.text).toContain('Porto');

    await engine.executeRaw('UPDATE sources SET archived = true WHERE id = $1', [sourceId]);
    const archived = await read();
    expect(archived.conflicts).toMatchObject({ found: false, conflicts: [] });
    expect(archived.timeline).toMatchObject({ found: false, events: [] });
    expect(archived.text).not.toContain('Lisbon');
    expect(archived.text).not.toContain('Porto');
  }, 60_000);

  test('a timeline row whose event page fails the page gate never contributes', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-event-host', 'Leiria');
    const hostId = await pageId(engine, sourceId, 'notes/acme-example-press');
    const otherSource = await newSource(engine);
    const events: Array<[string, string, string]> = [
      [sourceId, 'events/floor-event', 'Coimbra'],
      [sourceId, 'events/deleted-event', 'Aveiro'],
      [sourceId, 'events/quarantined-event', 'Viseu'],
      [otherSource, 'events/archived-event', 'Tomar'],
    ];
    const ids: Record<string, number> = {};
    for (const [src, slug, city] of events) {
      await putPage(engine, src, slug, page('note', `Event ${city}`, `Signing details for ${city}.`, 'date: 2026-05-01\n'));
      ids[city] = await pageId(engine, src, slug);
      await engine.executeRaw(`INSERT INTO timeline_entries (page_id, date, source, summary, detail, event_page_id) VALUES ($1, '2026-05-01', 'test', $2, '', $3)`,
        [hostId, `Acme example signed the ${city} deal`, ids[city]]);
    }
    // Both sources in scope: every event row shows. Home source only: the row whose event page is out of scope drops.
    const bothCtx = { ...localCtx(engine, sourceId), auth: { allowedSources: [sourceId, otherSource] } } as never;
    const open = await views(bothCtx);
    for (const city of ['Coimbra', 'Aveiro', 'Viseu', 'Tomar']) expect(open.timelineText).toContain(city);
    const homeOnly = await views(localCtx(engine, sourceId));
    expect(homeOnly.timelineText).toContain('Coimbra');
    expect(homeOnly.timelineText).not.toContain('Tomar');

    await engine.executeRaw(`UPDATE pages SET trust_tier = 'external_untrusted' WHERE id = $1`, [ids.Coimbra]);
    await engine.executeRaw('UPDATE pages SET deleted_at = now() WHERE id = $1', [ids.Aveiro]);
    await engine.executeRaw(`UPDATE pages SET frontmatter = COALESCE(frontmatter, '{}'::jsonb) || '{"quarantine": true}'::jsonb WHERE id = $1`, [ids.Viseu]);
    await engine.executeRaw('UPDATE sources SET archived = true WHERE id = $1', [otherSource]);
    const floored = await views({ ...localCtx(engine, sourceId), auth: { allowedSources: [sourceId, otherSource], minTrust: 'unknown' } } as never);
    for (const city of ['Coimbra', 'Aveiro', 'Viseu', 'Tomar']) expect(floored.timelineText).not.toContain(city);
    expect(floored.timelineText).toContain('Porto');
    const unfloored = await views(bothCtx);
    expect(unfloored.timelineText).toContain('Coimbra');
    for (const city of ['Aveiro', 'Viseu', 'Tomar']) expect(unfloored.timelineText).not.toContain(city);
  }, 60_000);

  test('a timeline row below the floor never contributes; its page still does', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-row-floor', 'Lagos');
    const hostId = await pageId(engine, sourceId, 'notes/acme-example-press');
    // The insert trigger stamps the writer's tier; an update that changes only trust_tier keeps the lowered tier.
    const [row] = await engine.executeRaw<{ id: number }>(`INSERT INTO timeline_entries (page_id, date, source, summary, detail) VALUES ($1, '2026-06-01', 'test', 'Acme example closed the Tavira office', '') RETURNING id`, [hostId]);
    await engine.executeRaw(`UPDATE timeline_entries SET trust_tier = 'external_untrusted' WHERE id = $1`, [row!.id]);
    const open = await views(localCtx(engine, sourceId));
    expect(open.timelineText).toContain('Tavira');
    const floored = await views({ ...localCtx(engine, sourceId), auth: { minTrust: 'unknown' } } as never);
    expect(floored.timelineText).not.toContain('Tavira');
    expect(floored.timelineText).toContain('Porto');
  }, 60_000);

  test('a page whose text projection is not served never contributes', async () => {
    const { sourceId, hiddenId } = await seed(engine, 'notes/acme-example-unprojected', 'Setubal');
    await addHiddenTimelineRow(engine, hiddenId, 'Setubal');
    const before = await views(localCtx(engine, sourceId));
    expect(before.values).toEqual(['Lisbon', 'Porto', 'Setubal']);
    expect(before.timelineText).toContain('Setubal');

    await engine.executeRaw('UPDATE pages SET text_projection_revision = NULL WHERE id = $1', [hiddenId]);
    const after = await views(localCtx(engine, sourceId));
    expect(after.values).toEqual(['Lisbon', 'Porto']);
    expect(JSON.stringify(after.conflicts)).not.toContain('Setubal');
    expect(after.timelineText).not.toContain('Setubal');
    expect(after.timelineText).toContain('Porto');
  }, 60_000);

  test('an entity page whose text projection is not served does not resolve the entity', async () => {
    const sourceId = await newSource(engine);
    await putPage(engine, sourceId, ENTITY, page('company', 'Acme secret title', 'Acme example builds widgets in Lisbon.'));
    await engine.executeRaw('UPDATE pages SET text_projection_revision = NULL WHERE source_id = $1 AND slug = $2', [sourceId, ENTITY]);
    const read = await views(localCtx(engine, sourceId));
    expect(read.conflicts).toMatchObject({ found: false, entity: null });
    expect(read.timeline).toMatchObject({ found: false, entity: null });
    expect(JSON.stringify([read.conflicts, read.timeline])).not.toContain('Acme secret title');
  }, 60_000);

  test('a remote caller never reads a page below the safe-chunk fence; a local caller still does', async () => {
    const { sourceId, hiddenId } = await seed(engine, 'notes/acme-example-unsealed', 'Beja');
    await addHiddenTimelineRow(engine, hiddenId, 'Beja');
    await engine.executeRaw('UPDATE pages SET chunker_version = 3 WHERE id = $1', [hiddenId]);
    const local = await views(localCtx(engine, sourceId));
    expect(local.values).toEqual(['Beja', 'Lisbon', 'Porto']);
    expect(local.timelineText).toContain('Beja');

    const remote = await views({ ...localCtx(engine, sourceId), remote: true } as never);
    expect(remote.values).toEqual(['Lisbon', 'Porto']);
    expect(JSON.stringify(remote.conflicts)).not.toContain('Beja');
    expect(remote.timelineText).not.toContain('Beja');
    expect(remote.timelineText).toContain('Porto');
  }, 60_000);

  test('a fact citation never names a provenance page that fails the page gate', async () => {
    const sourceId = await newSource(engine);
    await putPage(engine, sourceId, ENTITY, page('company', 'Acme example', 'Acme example makes widgets.', 'date: 2024-01-10\n'));
    await putPage(engine, sourceId, 'notes/open-provenance', page('note', 'Open note', 'Acme example notes.', 'date: 2026-01-01\n'));
    await putPage(engine, sourceId, 'notes/secret-provenance-zq9', page('note', 'Secret note', 'Acme example notes.', 'date: 2026-01-01\n'));
    for (const [city, day, prov] of [['Lisbon', '2026-01-05', 'notes/open-provenance'], ['Porto', '2026-02-05', 'notes/secret-provenance-zq9']] as const) {
      await engine.executeRaw(`INSERT INTO facts (source_id, entity_slug, fact, kind, source, visibility, confidence, valid_from, source_markdown_slug, dimension, value)
        VALUES ($1, $2, $3, 'fact', 'test', 'world', 1, $4::date, $5, 'hq_city', $6)`, [sourceId, ENTITY, `Acme example has its headquarters in ${city}`, day, prov, city]);
    }
    const secretId = await pageId(engine, sourceId, 'notes/secret-provenance-zq9');
    await engine.executeRaw(`UPDATE pages SET trust_tier = 'external_untrusted' WHERE id = $1`, [secretId]);
    const citations = (v: Record<string, any>) => [
      ...(v.conflicts.conflicts as Array<{ values: Array<{ citations: Array<{ fact_id: number | null; page_slug: string | null }> }> }>)
        .flatMap(c => c.values.flatMap(x => x.citations)),
      ...(v.timeline.events as Array<{ citation: { fact_id: number | null; page_slug: string | null } }>).map(e => e.citation),
    ].filter(c => c.fact_id !== null);

    const open = await views(localCtx(engine, sourceId));
    expect(citations(open).map(c => c.page_slug)).toContain('notes/secret-provenance-zq9');
    expect(citations(open).map(c => c.page_slug)).toContain('notes/open-provenance');

    const floored = await views({ ...localCtx(engine, sourceId), auth: { minTrust: 'unknown' } } as never);
    const cites = citations(floored);
    expect(JSON.stringify([floored.conflicts, floored.timeline])).toContain('Porto');
    expect(JSON.stringify([floored.conflicts, floored.timeline])).not.toContain('secret-provenance-zq9');
    expect(cites.map(c => c.page_slug)).toContain('notes/open-provenance');
    expect(cites.some(c => c.page_slug === null)).toBe(true);
  }, 60_000);
  const takesFence = (claim: string) => ['<!--- gbrain:takes:begin -->', '| # | claim | kind | who | weight | since | source |',
    '|---|---|---|---|---|---|---|', `| 1 | ${claim} | take | alice-example | 0.8 | 2026-04 | note |`, '<!--- gbrain:takes:end -->'].join('\n');
  /** Appends `text` to a page body and marks the new projection served, as the projection worker would. */
  async function appendBody(e: BrainEngine, id: number, text: string): Promise<void> {
    await e.executeRaw(`UPDATE pages SET compiled_truth = compiled_truth || E'\n\n' || $2 WHERE id = $1`, [id, text]);
    await e.executeRaw('UPDATE pages SET text_projection_revision = knowledge_revision WHERE id = $1', [id]);
  }
  /** Copies page `id` `n` times as `<prefix>-<i>` (every stored column but id and slug), with one timeline row each when asked. */
  async function clonePage(e: BrainEngine, id: number, prefix: string, n: number, timelineSummary?: string): Promise<void> {
    const cols = (await e.executeRaw<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'pages'
      AND table_schema = current_schema() AND is_generated = 'NEVER' AND is_identity = 'NO' AND COALESCE(column_default, '') NOT LIKE 'nextval%'
      AND column_name NOT IN ('id', 'slug')`)).map(r => `"${r.column_name}"`).join(', ');
    await e.executeRaw(`INSERT INTO pages (slug, ${cols}) SELECT $2 || '-' || g, ${cols} FROM pages, generate_series(1, $3::integer) g WHERE id = $1`, [id, prefix, n]);
    if (timelineSummary) {
      await e.executeRaw(`INSERT INTO timeline_entries (page_id, date, source, summary, detail) SELECT p.id, '2026-05-01', 'test', $2, '' FROM pages p
        WHERE p.source_id = (SELECT source_id FROM pages WHERE id = $1) AND p.slug LIKE $3`, [id, timelineSummary, `${prefix}-%`]);
    }
  }

  test('a mention only inside a takes fence never changes conflict candidates or scanned counts', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-open-extra', 'Braga');
    const before = await views(localCtx(engine, sourceId));
    await putPage(engine, sourceId, 'notes/weather-zq', page('note', 'Weather', 'Weather notes for the week.', 'date: 2026-05-01\n'));
    const weatherId = await pageId(engine, sourceId, 'notes/weather-zq');
    await appendBody(engine, weatherId, takesFence('Acme example builds widgets in Faro'));
    const after = await views(localCtx(engine, sourceId));
    expect(after.values).toEqual(before.values);
    expect(after.conflicts.scanned).toEqual(before.conflicts.scanned);
    expect(JSON.stringify(after.conflicts)).not.toContain('Faro');
    expect(JSON.stringify(after.conflicts)).not.toContain('weather-zq');
  }, 60_000);

  test('pages that name the entity only inside a takes fence never push a visible page out of the scan limit', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-limit-extra', 'Braga');
    await putPage(engine, sourceId, 'notes/private-mention', page('note', 'Private mention', 'Weather notes for the week.', 'date: 2026-05-01\n'));
    const privateId = await pageId(engine, sourceId, 'notes/private-mention');
    await appendBody(engine, privateId, takesFence('Acme example builds widgets in Faro'));
    await clonePage(engine, privateId, 'notes/private-mention', 100);
    const read = await views(localCtx(engine, sourceId));
    expect(read.values).toEqual(['Braga', 'Lisbon', 'Porto']);
    expect(read.conflicts.scanned.pages).toBe(3);
    expect(read.conflicts.truncated).toBe(false);
  }, 120_000);

  test('pages whose only entity heading is inside a takes fence never cap the timeline heading scan', async () => {
    const { sourceId } = await seed(engine, 'notes/acme-example-heading-extra', 'Braga');
    await putPage(engine, sourceId, 'notes/private-heading', page('note', 'Private heading', 'Weather notes for the week.', 'date: 2026-05-01\n'));
    const privateId = await pageId(engine, sourceId, 'notes/private-heading');
    await appendBody(engine, privateId, ['<!--- gbrain:takes:begin -->', '## Acme example', 'Opened a plant.', '<!--- gbrain:takes:end -->'].join('\n'));
    await clonePage(engine, privateId, 'notes/private-heading', 101, 'Opened a plant');
    const read = await views(localCtx(engine, sourceId));
    expect(read.timeline.truncated).toBe(false);
    expect(read.timelineText).toContain('Porto');
    expect(read.timelineText).not.toContain('private-heading');
  }, 120_000);
});
