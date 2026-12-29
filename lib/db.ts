import { neon } from "@neondatabase/serverless";
import type { BrewEntry, CoffeeLabel, LabelGroup } from "./types";
import { normalizeLabel } from "./types";

/**
 * Vercel's Postgres/Neon integration injects one of these. When none is set the
 * app still runs — the API reports `configured: false` and the client keeps
 * labels in localStorage instead.
 */
function connectionString(): string | undefined {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    undefined
  );
}

export function isDbConfigured(): boolean {
  return Boolean(connectionString());
}

let schemaReady: Promise<void> | null = null;

function client() {
  const url = connectionString();
  if (!url) throw new Error("No database configured");
  return neon(url);
}

function isUndefinedTable(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "code" in err) {
    if ((err as { code?: unknown }).code === "42P01") return true;
  }
  return /relation "coffee_(labels|groups|entries)" does not exist/i.test(String(err));
}

async function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    const sql = client();
    schemaReady = (async () => {
      await Promise.all([
        sql`
          CREATE TABLE IF NOT EXISTS coffee_labels (
            id          TEXT PRIMARY KEY,
            data        JSONB NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS coffee_groups (
            id          TEXT PRIMARY KEY,
            data        JSONB NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS coffee_entries (
            id          TEXT PRIMARY KEY,
            label_id    TEXT NOT NULL,
            data        JSONB NOT NULL,
            brewed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
          )
        `,
      ]);
      await Promise.all([
        sql`
          CREATE INDEX IF NOT EXISTS coffee_labels_updated_at_idx
          ON coffee_labels (updated_at DESC)
        `,
        sql`
          CREATE INDEX IF NOT EXISTS coffee_entries_label_idx
          ON coffee_entries (label_id, brewed_at DESC)
        `,
      ]);
    })().catch((err) => {
      // Let the next call retry rather than caching a failure forever.
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

/**
 * Run a query directly without paying for 5 DDL round-trips on every cold
 * start. On a brand-new database where the tables do not exist yet (42P01),
 * create them once and retry.
 */
async function withSchema<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isUndefinedTable(err)) throw err;
    await ensureSchema();
    return fn();
  }
}

type Row = { id: string; data: CoffeeLabel };

function toLabel(row: Row): CoffeeLabel {
  return normalizeLabel({ ...row.data, id: row.id });
}

export async function listLabels(): Promise<CoffeeLabel[]> {
  return withSchema(async () => {
    const sql = client();
    const rows = (await sql`
      SELECT id, data FROM coffee_labels ORDER BY updated_at DESC
    `) as Row[];
    return rows.map(toLabel);
  });
}

export async function getLabel(id: string): Promise<CoffeeLabel | null> {
  return withSchema(async () => {
    const sql = client();
    const rows = (await sql`
      SELECT id, data FROM coffee_labels WHERE id = ${id}
    `) as Row[];
    return rows[0] ? toLabel(rows[0]) : null;
  });
}

export async function saveLabel(label: CoffeeLabel): Promise<CoffeeLabel> {
  return withSchema(async () => {
    const sql = client();
    const next = { ...label, updatedAt: new Date().toISOString() };
    await sql`
      INSERT INTO coffee_labels (id, data)
      VALUES (${next.id}, ${JSON.stringify(next)}::jsonb)
      ON CONFLICT (id) DO UPDATE
        SET data = EXCLUDED.data, updated_at = now()
    `;
    return next;
  });
}

export async function deleteLabel(id: string): Promise<void> {
  return withSchema(async () => {
    const sql = client();
    await sql`DELETE FROM coffee_labels WHERE id = ${id}`;
  });
}

/* ------------------------------- groups ------------------------------- */

type GroupRow = { id: string; data: LabelGroup };

export async function listGroups(): Promise<LabelGroup[]> {
  return withSchema(async () => {
    const sql = client();
    const rows = (await sql`
      SELECT id, data FROM coffee_groups ORDER BY created_at ASC
    `) as GroupRow[];
    return rows.map((r) => ({ ...r.data, id: r.id }));
  });
}

export async function listLibrary(): Promise<{
  labels: CoffeeLabel[];
  groups: LabelGroup[];
}> {
  return withSchema(async () => {
    const sql = client();
    const [labelRows, groupRows] = (await Promise.all([
      sql`SELECT id, data FROM coffee_labels ORDER BY updated_at DESC`,
      sql`SELECT id, data FROM coffee_groups ORDER BY created_at ASC`,
    ])) as [Row[], GroupRow[]];
    return {
      labels: labelRows.map(toLabel),
      groups: groupRows.map((r) => ({ ...r.data, id: r.id })),
    };
  });
}

export async function saveGroup(group: LabelGroup): Promise<LabelGroup> {
  return withSchema(async () => {
    const sql = client();
    await sql`
      INSERT INTO coffee_groups (id, data)
      VALUES (${group.id}, ${JSON.stringify(group)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data
    `;
    return group;
  });
}

/* ------------------------------- brew log -------------------------------- */

type EntryRow = { id: string; data: BrewEntry };

export async function listEntries(labelId?: string): Promise<BrewEntry[]> {
  return withSchema(async () => {
    const sql = client();
    const rows = (labelId
      ? await sql`
          SELECT id, data FROM coffee_entries
          WHERE label_id = ${labelId} ORDER BY brewed_at DESC
        `
      : await sql`
          SELECT id, data FROM coffee_entries ORDER BY brewed_at DESC LIMIT 500
        `) as EntryRow[];
    return rows.map((r) => ({ ...r.data, id: r.id }));
  });
}

export async function saveEntry(entry: BrewEntry): Promise<BrewEntry> {
  return withSchema(async () => {
    const sql = client();
    await sql`
      INSERT INTO coffee_entries (id, label_id, data, brewed_at)
      VALUES (${entry.id}, ${entry.labelId}, ${JSON.stringify(entry)}::jsonb,
              ${entry.brewedAt})
      ON CONFLICT (id) DO UPDATE
        SET data = EXCLUDED.data, brewed_at = EXCLUDED.brewed_at
    `;
    return entry;
  });
}

export async function deleteEntry(id: string): Promise<void> {
  return withSchema(async () => {
    const sql = client();
    await sql`DELETE FROM coffee_entries WHERE id = ${id}`;
  });
}

/** Removes the group and clears it from any label that referenced it. */
export async function deleteGroup(id: string): Promise<void> {
  return withSchema(async () => {
    const sql = client();
    await sql`DELETE FROM coffee_groups WHERE id = ${id}`;
    await sql`
      UPDATE coffee_labels
      SET data = jsonb_set(data, '{groupId}', '""'::jsonb)
      WHERE data->>'groupId' = ${id}
    `;
  });
}
