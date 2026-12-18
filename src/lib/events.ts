/**
 * A5 · Events metadata.
 *
 * Light wrapper around gig metadata that lives alongside the F4 `plays`
 * table in the active drive's library.db. Events are *not* foreign-keyed
 * from `plays`: instead we join on `plays.gig_date = events.date`. That
 * sidesteps re-altering the existing plays schema (owned by the Rust
 * history-importer) and keeps the events module wholly additive — a new
 * drive that's never imported history still gets a working events table
 * the moment the user opens this module.
 *
 * Storage:
 *   - Tauri runtime: an `events` table inside the active drive's
 *     library.db (same file as `plays`, `tracks`, `user_tags` etc).
 *     We don't own db.ts so we open the DB ourselves and lazily run
 *     CREATE TABLE IF NOT EXISTS on first access — same pattern as
 *     `lib/tags.ts`.
 *   - Browser/Vite dev: localStorage under `events/index`. Mirrors the
 *     fallback in saved-lists.ts so the UI keeps working without a
 *     Rust runtime.
 *
 * Public API is identical in both modes so the EventsManager UI never
 * has to branch.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser, lsGet, lsSet } from "./browser";
import { getActiveDriveId, getActiveLibraryDbPath } from "./drives";

export type EventType =
  | "wedding"
  | "club"
  | "corporate"
  | "private"
  | "other";

export const EVENT_TYPES: EventType[] = [
  "wedding",
  "club",
  "corporate",
  "private",
  "other",
];

export type Event = {
  id: number;
  /** ISO `yyyy-mm-dd` — matches plays.gig_date exactly so the join is a
   *  plain string equality (no date parsing on the SQL side). */
  date: string;
  name: string | null;
  type: EventType;
  venue: string | null;
  notes: string | null;
  created_at: number;
};

// ─── Tauri-mode DB plumbing ────────────────────────────────────────────────
let _db: Awaited<ReturnType<typeof Database.load>> | null = null;
let _dbUuid: string | null = null;
let _schemaReady = false;

/** Reset the cached SQLite handle. Called by the drive-switch hook so
 *  event operations point at the new drive's library.db. */
export function resetEventsDbCache(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}

async function getEventsDb() {
  const driveId = await getActiveDriveId();
  if (_db && _dbUuid === driveId && _schemaReady) return _db;
  if (_db && _dbUuid !== driveId) {
    try {
      await _db.close();
    } catch {
      /* best-effort close */
    }
    _db = null;
    _schemaReady = false;
  }
  if (!_db) {
    const dbPath = await getActiveLibraryDbPath();
    _db = await Database.load(`sqlite:${dbPath}`);
    _dbUuid = driveId;
  }
  if (!_schemaReady) {
    await _db.execute(
      `CREATE TABLE IF NOT EXISTS events (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         date TEXT NOT NULL,
         name TEXT,
         type TEXT NOT NULL,
         venue TEXT,
         notes TEXT,
         created_at INTEGER NOT NULL,
         UNIQUE(date, name)
       )`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_events_date ON events(date)`,
    );
    await _db.execute(
      `CREATE INDEX IF NOT EXISTS idx_events_type ON events(type)`,
    );
    _schemaReady = true;
  }
  return _db;
}

// ─── Browser-mode storage ──────────────────────────────────────────────────
const BROWSER_INDEX_KEY = "events/index";

type BrowserIndex = { nextId: number; events: Event[] };

function bIndex(): BrowserIndex {
  return lsGet<BrowserIndex>(BROWSER_INDEX_KEY, { nextId: 1, events: [] });
}
function bWriteIndex(ix: BrowserIndex): void {
  lsSet(BROWSER_INDEX_KEY, ix);
}

// ─── Utilities ─────────────────────────────────────────────────────────────

function normalizeType(t: string | null | undefined): EventType {
  const v = (t ?? "").trim().toLowerCase();
  if (
    v === "wedding" ||
    v === "club" ||
    v === "corporate" ||
    v === "private" ||
    v === "other"
  ) {
    return v;
  }
  return "other";
}

/** UNIQUE(date, name) treats NULLs as distinct under SQLite semantics —
 *  match that behavior in the browser-mode dedupe so the two backends
 *  agree on collision rules. */
function sameKey(a: Event, b: { date: string; name: string | null }): boolean {
  if (a.date !== b.date) return false;
  if (a.name == null || b.name == null) return false; // NULLs always distinct
  return a.name === b.name;
}

// ─── Public API ────────────────────────────────────────────────────────────

export async function listEvents(opts?: {
  from?: string;
  to?: string;
  type?: EventType;
}): Promise<Event[]> {
  const from = opts?.from;
  const to = opts?.to;
  const type = opts?.type;

  if (isInBrowser()) {
    let rows = [...bIndex().events];
    if (from) rows = rows.filter((e) => e.date >= from);
    if (to) rows = rows.filter((e) => e.date <= to);
    if (type) rows = rows.filter((e) => e.type === type);
    rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return rows;
  }

  const db = await getEventsDb();
  const clauses: string[] = [];
  const params: Array<string> = [];
  if (from) {
    clauses.push("date >= ?");
    params.push(from);
  }
  if (to) {
    clauses.push("date <= ?");
    params.push(to);
  }
  if (type) {
    clauses.push("type = ?");
    params.push(type);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await db.select<Event[]>(
    `SELECT id, date, name, type, venue, notes, created_at
       FROM events
       ${where}
       ORDER BY date DESC, id DESC`,
    params,
  );
  return rows.map((r) => ({ ...r, type: normalizeType(r.type) }));
}

export async function getEventForDate(date: string): Promise<Event | null> {
  if (isInBrowser()) {
    const rows = bIndex().events.filter((e) => e.date === date);
    return rows[0] ?? null;
  }
  const db = await getEventsDb();
  const rows = await db.select<Event[]>(
    `SELECT id, date, name, type, venue, notes, created_at
       FROM events
       WHERE date = ?
       ORDER BY id ASC
       LIMIT 1`,
    [date],
  );
  if (rows.length === 0) return null;
  return { ...rows[0], type: normalizeType(rows[0].type) };
}

export async function createEvent(
  e: Omit<Event, "id" | "created_at">,
): Promise<Event> {
  if (!e.date || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
    throw new Error("Event date must be in yyyy-mm-dd format");
  }
  const name = e.name && e.name.trim() ? e.name.trim() : null;
  const type = normalizeType(e.type);
  const venue = e.venue && e.venue.trim() ? e.venue.trim() : null;
  const notes = e.notes && e.notes.trim() ? e.notes.trim() : null;
  const created_at = Math.floor(Date.now() / 1000);

  if (isInBrowser()) {
    const ix = bIndex();
    // Replicate SQLite UNIQUE(date, name) — only collide when both
    // values are non-null and identical.
    if (name != null) {
      const dup = ix.events.find((row) => sameKey(row, { date: e.date, name }));
      if (dup) {
        throw new Error(
          `An event named "${name}" already exists on ${e.date}`,
        );
      }
    }
    const next: Event = {
      id: ix.nextId,
      date: e.date,
      name,
      type,
      venue,
      notes,
      created_at,
    };
    ix.events.push(next);
    ix.nextId += 1;
    bWriteIndex(ix);
    return next;
  }

  const db = await getEventsDb();
  const res = await db.execute(
    `INSERT INTO events (date, name, type, venue, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [e.date, name, type, venue, notes, created_at],
  );
  return {
    id: Number(res.lastInsertId),
    date: e.date,
    name,
    type,
    venue,
    notes,
    created_at,
  };
}

export async function updateEvent(
  id: number,
  patch: Partial<Omit<Event, "id" | "created_at">>,
): Promise<Event> {
  if (isInBrowser()) {
    const ix = bIndex();
    const idx = ix.events.findIndex((e) => e.id === id);
    if (idx === -1) throw new Error(`Event ${id} not found`);
    const cur = ix.events[idx];
    const next: Event = {
      ...cur,
      ...(patch.date !== undefined ? { date: patch.date } : {}),
      ...(patch.name !== undefined
        ? { name: patch.name && patch.name.trim() ? patch.name.trim() : null }
        : {}),
      ...(patch.type !== undefined ? { type: normalizeType(patch.type) } : {}),
      ...(patch.venue !== undefined
        ? {
            venue:
              patch.venue && patch.venue.trim() ? patch.venue.trim() : null,
          }
        : {}),
      ...(patch.notes !== undefined
        ? {
            notes:
              patch.notes && patch.notes.trim() ? patch.notes.trim() : null,
          }
        : {}),
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) {
      throw new Error("Event date must be in yyyy-mm-dd format");
    }
    if (next.name != null) {
      const dup = ix.events.find(
        (row) =>
          row.id !== id && sameKey(row, { date: next.date, name: next.name }),
      );
      if (dup) {
        throw new Error(
          `An event named "${next.name}" already exists on ${next.date}`,
        );
      }
    }
    ix.events[idx] = next;
    bWriteIndex(ix);
    return next;
  }

  const db = await getEventsDb();
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  if (patch.date !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.date)) {
      throw new Error("Event date must be in yyyy-mm-dd format");
    }
    sets.push("date = ?");
    params.push(patch.date);
  }
  if (patch.name !== undefined) {
    sets.push("name = ?");
    params.push(patch.name && patch.name.trim() ? patch.name.trim() : null);
  }
  if (patch.type !== undefined) {
    sets.push("type = ?");
    params.push(normalizeType(patch.type));
  }
  if (patch.venue !== undefined) {
    sets.push("venue = ?");
    params.push(patch.venue && patch.venue.trim() ? patch.venue.trim() : null);
  }
  if (patch.notes !== undefined) {
    sets.push("notes = ?");
    params.push(patch.notes && patch.notes.trim() ? patch.notes.trim() : null);
  }
  if (sets.length === 0) {
    const rows = await db.select<Event[]>(
      `SELECT id, date, name, type, venue, notes, created_at
         FROM events WHERE id = ?`,
      [id],
    );
    if (rows.length === 0) throw new Error(`Event ${id} not found`);
    return { ...rows[0], type: normalizeType(rows[0].type) };
  }
  params.push(id);
  await db.execute(`UPDATE events SET ${sets.join(", ")} WHERE id = ?`, params);
  const rows = await db.select<Event[]>(
    `SELECT id, date, name, type, venue, notes, created_at
       FROM events WHERE id = ?`,
    [id],
  );
  if (rows.length === 0) throw new Error(`Event ${id} not found`);
  return { ...rows[0], type: normalizeType(rows[0].type) };
}

export async function deleteEvent(id: number): Promise<void> {
  if (isInBrowser()) {
    const ix = bIndex();
    ix.events = ix.events.filter((e) => e.id !== id);
    bWriteIndex(ix);
    return;
  }
  const db = await getEventsDb();
  await db.execute("DELETE FROM events WHERE id = ?", [id]);
}

/**
 * For each distinct `gig_date` in `plays` that doesn't yet have an event
 * row, create a placeholder event with type="other" and name=null. The
 * user can then re-classify in the EventsManager UI.
 *
 * Browser-mode returns `{ created: 0 }` since the plays table only lives
 * inside the Tauri-side SQLite database.
 */
export async function autoCreateEventsFromPlays(): Promise<{ created: number }> {
  if (isInBrowser()) return { created: 0 };

  const db = await getEventsDb();
  // Pull every distinct gig_date from plays. If the table doesn't exist
  // (drive has no Serato history yet) we swallow the error and report
  // zero.
  let dates: Array<{ gig_date: string }> = [];
  try {
    dates = await db.select<Array<{ gig_date: string }>>(
      `SELECT DISTINCT gig_date FROM plays WHERE gig_date IS NOT NULL`,
    );
  } catch {
    return { created: 0 };
  }
  if (dates.length === 0) return { created: 0 };

  // Find which dates already have at least one event row. We compare
  // against (date, name IS NULL) so a user-named event ("Sarah & Tom")
  // doesn't suppress the "placeholder slot for that day" we'd want to
  // create automatically — but in practice once a real event exists for
  // that date the user has already classified it, so we skip.
  const existing = await db.select<Array<{ date: string }>>(
    `SELECT DISTINCT date FROM events`,
  );
  const have = new Set(existing.map((r) => r.date));

  const now = Math.floor(Date.now() / 1000);
  let created = 0;
  for (const { gig_date } of dates) {
    if (!gig_date || have.has(gig_date)) continue;
    try {
      await db.execute(
        `INSERT INTO events (date, name, type, venue, notes, created_at)
         VALUES (?, NULL, 'other', NULL, NULL, ?)`,
        [gig_date, now],
      );
      created += 1;
      have.add(gig_date);
    } catch {
      // UNIQUE collision (date, NULL name) — SQLite treats NULL as
      // distinct so this shouldn't fire, but be defensive.
    }
  }
  return { created };
}

// ─── Test-only reset hook ──────────────────────────────────────────────────
/** @internal */
export function _resetEventsModuleForTests(): void {
  _db = null;
  _dbUuid = null;
  _schemaReady = false;
}
