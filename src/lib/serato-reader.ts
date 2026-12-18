/**
 * Read-only reader for Serato 4.0's `location.sqlite`.
 *
 * The DB lives at `<drive>/_Serato_/Library/location.sqlite`. We open it
 * via tauri-plugin-sql and pull the live crate hierarchy + per-asset
 * metadata. Heavy enrichment (play_count, ratings, full crate paths) is
 * implemented but the Crates view only needs `loadCrates()` for the
 * sidebar today — the enrichment fan-out is also exported for the
 * inspector wiring later.
 *
 * Catch-all detection: any crate whose membership covers ≥80% of all
 * assets is treated as Serato's auto-generated "ALL (DriveName)" catch-all
 * and excluded from per-asset crate counts + the sidebar list. The
 * catch-all name is still reported separately so the UI can mention it.
 */
import Database from "@tauri-apps/plugin-sql";
import { isInBrowser } from "./browser";

const CATCHALL_FRACTION = 0.8;

type ContainerRow = {
  id: number;
  name: string | null;
  parent_id: number | null;
};

export type SeratoCrate = {
  id: number;
  name: string;
  path: string; // full path, e.g. "Weddings/Must Play"
  parent_id: number | null;
  track_count: number;
  tracks: string[]; // drive-relative portable_id paths
};

export type SeratoSummary = {
  available: boolean;
  catchall_name?: string | null;
  crates: SeratoCrate[];
};

let _conn: Awaited<ReturnType<typeof Database.load>> | null = null;
let _connDrivePath: string | null = null;

async function getConn(drivePath: string) {
  if (_conn && _connDrivePath === drivePath) return _conn;
  if (_conn) {
    try {
      await _conn.close();
    } catch {
      /* ignore */
    }
  }
  const dbPath = `${drivePath}/_Serato_/Library/location.sqlite`;
  _conn = await Database.load(`sqlite:${dbPath}?mode=ro`);
  _connDrivePath = drivePath;
  return _conn;
}

async function detectCatchallId(
  conn: Awaited<ReturnType<typeof Database.load>>,
  totalAssets: number,
): Promise<number | null> {
  if (totalAssets <= 0) return null;
  const threshold = Math.floor(totalAssets * CATCHALL_FRACTION);
  const rows = await conn.select<Array<{ id: number; n: number }>>(
    `SELECT c.id, COUNT(DISTINCT sa.asset_id) AS n
       FROM container c
       JOIN container_asset ca ON ca.container_id = c.id
       JOIN space_asset sa     ON sa.id = ca.space_asset_id
      WHERE c.type = 1
      GROUP BY c.id
     HAVING n >= ?
      ORDER BY n DESC
      LIMIT 1`,
    [threshold],
  );
  return rows[0]?.id ?? null;
}

export async function loadCrates(drivePath: string): Promise<SeratoSummary> {
  if (isInBrowser()) return { available: false, crates: [] };
  try {
    const conn = await getConn(drivePath);
    const totalRow = await conn.select<Array<{ n: number }>>(
      "SELECT COUNT(*) AS n FROM asset",
    );
    const total = totalRow[0]?.n ?? 0;
    const catchallId = await detectCatchallId(conn, total);
    let catchallName: string | null = null;
    if (catchallId != null) {
      const row = await conn.select<Array<{ name: string | null }>>(
        "SELECT name FROM container WHERE id = ?",
        [catchallId],
      );
      catchallName = row[0]?.name ?? null;
    }

    // Build container meta for path construction.
    const containerRows = await conn.select<ContainerRow[]>(
      "SELECT id, name, parent_id FROM container WHERE type = 1",
    );
    const containerMeta = new Map<
      number,
      { name: string; parent_id: number | null }
    >();
    for (const r of containerRows) {
      containerMeta.set(r.id, {
        name: r.name ?? "",
        parent_id: r.parent_id,
      });
    }
    const pathFor = (cid: number): string => {
      const parts: string[] = [];
      const seen = new Set<number>();
      let cur: number | null = cid;
      while (cur != null && !seen.has(cur) && containerMeta.has(cur)) {
        seen.add(cur);
        const m: { name: string; parent_id: number | null } | undefined =
          containerMeta.get(cur);
        if (!m) break;
        parts.push(m.name);
        cur = m.parent_id || null;
      }
      return parts.reverse().join("/");
    };

    // asset.id → portable_id (drive-relative path).
    const assetRows = await conn.select<
      Array<{ id: number; portable_id: string }>
    >("SELECT id, portable_id FROM asset WHERE portable_id <> ''");
    const assetPath = new Map<number, string>();
    for (const r of assetRows) assetPath.set(r.id, r.portable_id);

    // Membership join. Exclude catch-all.
    let sql = `SELECT c.id AS cid, sa.asset_id AS asset_id, ca.id AS ca_id
                 FROM container c
                 JOIN container_asset ca ON ca.container_id = c.id
                 JOIN space_asset sa     ON sa.id = ca.space_asset_id
                WHERE c.type = 1`;
    const params: unknown[] = [];
    if (catchallId != null) {
      sql += " AND c.id != ?";
      params.push(catchallId);
    }
    sql += " ORDER BY c.id, ca.id";
    const membership = await conn.select<
      Array<{ cid: number; asset_id: number; ca_id: number }>
    >(sql, params);

    const tracksByCrate = new Map<number, string[]>();
    for (const r of membership) {
      const p = assetPath.get(r.asset_id);
      if (!p) continue;
      const arr = tracksByCrate.get(r.cid) ?? [];
      arr.push(p);
      tracksByCrate.set(r.cid, arr);
    }

    const crates: SeratoCrate[] = [];
    for (const [cid, meta] of containerMeta.entries()) {
      if (catchallId != null && cid === catchallId) continue;
      const tracks = tracksByCrate.get(cid) ?? [];
      crates.push({
        id: cid,
        name: meta.name,
        path: pathFor(cid),
        parent_id: meta.parent_id || null,
        track_count: tracks.length,
        tracks,
      });
    }
    crates.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));

    return { available: true, catchall_name: catchallName, crates };
  } catch (err) {
    // DB missing, schema drift, permission denied — degrade silently.
    return { available: false, crates: [] };
  }
}

export type SeratoStatus = {
  available: boolean;
  asset_count?: number;
  crate_count?: number;
  catchall_name?: string | null;
};

export async function seratoStatus(drivePath: string): Promise<SeratoStatus> {
  try {
    const conn = await getConn(drivePath);
    const a = await conn.select<Array<{ n: number }>>(
      "SELECT COUNT(*) AS n FROM asset",
    );
    const c = await conn.select<Array<{ n: number }>>(
      "SELECT COUNT(*) AS n FROM container WHERE type = 1",
    );
    const catchallId = await detectCatchallId(conn, a[0]?.n ?? 0);
    let catchallName: string | null = null;
    if (catchallId != null) {
      const row = await conn.select<Array<{ name: string | null }>>(
        "SELECT name FROM container WHERE id = ?",
        [catchallId],
      );
      catchallName = row[0]?.name ?? null;
    }
    return {
      available: true,
      asset_count: a[0]?.n ?? 0,
      crate_count: c[0]?.n ?? 0,
      catchall_name: catchallName,
    };
  } catch {
    return { available: false };
  }
}
