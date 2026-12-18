/**
 * Autofill — fill in missing metadata (year / genre / album) by looking
 * each track up against external sources and proposing values, gated by
 * the user's field-mapping rules.
 *
 * Sources (Spotify / Discogs / MusicBrainz) each return a TrackMeta. Per
 * field, we walk that field's source-priority list and take the first
 * source that actually returned a value — so a DJ can say "genre from
 * Discogs, but if Discogs has nothing, fall back to Spotify."
 *
 * Flow:
 *   1. lookupTracks() — for each track, query every enabled+available
 *      source once, then resolve each field by priority + the field's
 *      fill rule (resolveFill). Produces a Proposal listing what *would*
 *      change and which source each value came from.
 *   2. The UI shows proposals; the user unchecks any they don't want.
 *   3. applyProposals() — writes the accepted changes via queueFieldEdit
 *      (source = "autofill") so they land in pending_tag_edits, mirror
 *      into tracks, and get one revertable history batch.
 */
import type { Track } from "./db";
import type { SpotifyCreds, TrackMeta } from "./spotify";
import { searchTrackMeta as spotifySearch } from "./spotify";
import { searchTrackMeta as discogsSearch } from "./discogs";
import { searchTrackMeta as musicbrainzSearch } from "./musicbrainz";
import { queueFieldEdit, type FieldName } from "./bulk-edit";
import { newBatchId } from "./edit-history";
import {
  ENABLED_SOURCES,
  FILLABLE_FIELDS,
  resolveFill,
  type AutofillSource,
  type FieldMapping,
  type FillableField,
} from "./field-mapping";

/** Credentials/tokens per source. A source with no creds is skipped. */
export type AutofillCreds = {
  spotify?: SpotifyCreds;
  discogs?: { key: string; secret: string };
};

/** A single proposed change for one field of one track. */
export type FieldProposal = {
  field: FillableField;
  current: string | null;
  proposed: string;
  /** Which source supplied this value. */
  source: AutofillSource;
  /** User toggle — applied only when true. Defaults true. */
  accepted: boolean;
};

export type Proposal = {
  path: string;
  artist: string;
  title: string;
  /** What a source matched to — shown so the DJ can sanity-check. */
  matchedAs: string | null;
  confidence: number;
  fields: FieldProposal[];
  /** Set when the lookup found nothing or errored. */
  note?: string;
};

export type LookupProgress = { done: number; total: number; current?: string };

function currentValue(t: Track, field: FillableField): string | null {
  if (field === "year") return t.year == null ? null : String(t.year);
  if (field === "genre") return t.genre || null;
  if (field === "album") return t.album || null;
  return null;
}

function metaValue(meta: TrackMeta, field: FillableField): string | null {
  if (field === "year") return meta.year == null ? null : String(meta.year);
  if (field === "genre") return meta.genre;
  if (field === "album") return meta.album;
  return null;
}

/** Can this source run given the creds we have + the enabled set? */
function sourceAvailable(s: AutofillSource, creds: AutofillCreds): boolean {
  if (!ENABLED_SOURCES.includes(s)) return false;
  if (s === "spotify") return !!creds.spotify?.clientId;
  if (s === "discogs") return !!creds.discogs?.key && !!creds.discogs?.secret;
  if (s === "musicbrainz") return true;
  return false;
}

/**
 * Would looking this track up change anything, given the rules? Under
 * "fill blanks only" a fully-tagged track can never change — so we skip the
 * network call entirely. Saves a huge number of requests when autofilling a
 * mostly-tagged library.
 */
function trackNeedsLookup(t: Track, mapping: FieldMapping): boolean {
  for (const field of FILLABLE_FIELDS) {
    const rule = mapping[field];
    if (rule.mode === "skip") continue;
    if (rule.mode === "overwrite") return true;
    const cur = currentValue(t, field);
    if (cur == null || cur.trim() === "") return true;
  }
  return false;
}

/** The set of sources worth querying for this mapping, in a stable order. */
export function sourcesToQuery(
  mapping: FieldMapping,
  creds: AutofillCreds,
): AutofillSource[] {
  const wanted = new Set<AutofillSource>();
  for (const field of FILLABLE_FIELDS) {
    const rule = mapping[field];
    if (rule.mode === "skip") continue;
    for (const s of rule.sources) wanted.add(s);
  }
  return Array.from(wanted).filter((s) => sourceAvailable(s, creds));
}

async function querySource(
  source: AutofillSource,
  artist: string,
  title: string,
  creds: AutofillCreds,
): Promise<TrackMeta | null> {
  if (source === "spotify" && creds.spotify) {
    return spotifySearch(artist, title, creds.spotify);
  }
  if (source === "discogs" && creds.discogs) {
    return discogsSearch(artist, title, creds.discogs);
  }
  if (source === "musicbrainz") {
    return musicbrainzSearch(artist, title);
  }
  return null;
}

/**
 * Look up every track and build proposals. Only fields the mapping permits
 * (and that would actually change something) appear in `fields`. Tracks with
 * no proposed changes are still returned (with a note) so the UI can show
 * "nothing to fill / no match" honestly.
 */
export async function lookupTracks(
  tracks: Track[],
  creds: AutofillCreds,
  mapping: FieldMapping,
  onProgress?: (p: LookupProgress) => void,
  signal?: AbortSignal,
): Promise<Proposal[]> {
  const out: Proposal[] = [];
  const total = tracks.length;
  const sources = sourcesToQuery(mapping, creds);

  for (let i = 0; i < tracks.length; i++) {
    // Cancellation: stop between tracks and return what we have so far.
    // (Sources throttle ~1s, so at most one in-flight request finishes.)
    if (signal?.aborted) break;
    const t = tracks[i];
    const proposal: Proposal = {
      path: t.path,
      artist: t.artist,
      title: t.title,
      matchedAs: null,
      confidence: 0,
      fields: [],
    };

    // Skip the network entirely when no field could change (fully-tagged
    // track under blanks-only rules).
    if (!trackNeedsLookup(t, mapping)) {
      proposal.note = "nothing to fill";
      out.push(proposal);
      onProgress?.({ done: i + 1, total, current: `${t.artist} — ${t.title}` });
      continue;
    }

    // Query each available source once for this track.
    const results = new Map<AutofillSource, TrackMeta | null>();
    const errors: string[] = [];
    for (const s of sources) {
      try {
        results.set(s, await querySource(s, t.artist, t.title, creds));
      } catch (e) {
        results.set(s, null);
        errors.push(`${s}: ${(e as Error).message}`);
      }
    }

    // Pick the highest-confidence match to show as "matched as".
    let bestMeta: TrackMeta | null = null;
    for (const meta of results.values()) {
      if (meta && (!bestMeta || meta.confidence > bestMeta.confidence)) {
        bestMeta = meta;
      }
    }
    if (bestMeta) {
      proposal.matchedAs = `${bestMeta.matchedArtist} — ${bestMeta.matchedTitle}`;
      proposal.confidence = bestMeta.confidence;
    }

    // Resolve each field by its source priority.
    for (const field of FILLABLE_FIELDS) {
      const rule = mapping[field];
      if (rule.mode === "skip") continue;
      const cur = currentValue(t, field);
      for (const s of rule.sources) {
        if (!results.has(s)) continue;
        const meta = results.get(s);
        const proposed = meta ? metaValue(meta, field) : null;
        const write = resolveFill(rule, cur, proposed);
        if (write != null) {
          proposal.fields.push({
            field,
            current: cur,
            proposed: write,
            source: s,
            accepted: true,
          });
          break; // first source with a usable value wins
        }
      }
    }

    if (proposal.fields.length === 0 && !proposal.matchedAs) {
      proposal.note = errors.length > 0 ? errors[0] : "no match";
    } else if (proposal.fields.length === 0) {
      proposal.note = "nothing to fill";
    } else if (errors.length > 0) {
      // Some fields filled but a source errored — surface it, don't hide.
      proposal.note = errors[0];
    }

    out.push(proposal);
    onProgress?.({ done: i + 1, total, current: `${t.artist} — ${t.title}` });
  }
  return out;
}

export type ApplyResult = {
  tracksChanged: number;
  fieldsWritten: number;
  batchId: string;
  errors: string[];
};

/**
 * Apply the accepted field proposals. Groups by field + value so we issue
 * one queueFieldEdit per distinct (field, value), all under a single
 * history batch so the whole autofill is one revertable action.
 */
export async function applyProposals(
  proposals: Proposal[],
): Promise<ApplyResult> {
  const batchId = newBatchId();
  const errors: string[] = [];
  const byField = new Map<FillableField, Array<{ path: string; value: string }>>();
  const changedPaths = new Set<string>();

  for (const p of proposals) {
    for (const f of p.fields) {
      if (!f.accepted) continue;
      const list = byField.get(f.field) ?? [];
      list.push({ path: p.path, value: f.proposed });
      byField.set(f.field, list);
      changedPaths.add(p.path);
    }
  }

  let fieldsWritten = 0;
  for (const [field, items] of byField) {
    const byValue = new Map<string, string[]>();
    for (const it of items) {
      const arr = byValue.get(it.value) ?? [];
      arr.push(it.path);
      byValue.set(it.value, arr);
    }
    for (const [value, paths] of byValue) {
      try {
        const res = await queueFieldEdit(paths, field as FieldName, value, {
          source: "autofill",
          batchId,
        });
        fieldsWritten += res.queued ?? 0;
        for (const m of res.errorMessages) errors.push(m);
      } catch (e) {
        errors.push(`${field}=${value}: ${(e as Error).message}`);
      }
    }
  }

  return {
    tracksChanged: changedPaths.size,
    fieldsWritten,
    batchId,
    errors,
  };
}

/** Convenience: tracks worth running autofill on (missing year or genre). */
export function tracksMissingMetadata(tracks: Track[]): Track[] {
  return tracks.filter(
    (t) => t.year == null || !t.genre || t.genre.trim() === "",
  );
}
