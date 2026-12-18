import { beforeEach, describe, expect, it, vi } from "vitest";

// Tauri plugins error when imported in Node — stub them out before
// importing events.ts. We exercise the browser-mode (localStorage) code
// paths exclusively from tests, but the imports still need to resolve.
vi.mock("@tauri-apps/plugin-sql", () => ({
  default: { load: vi.fn() },
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(),
  join: vi.fn(),
}));

import {
  EVENT_TYPES,
  autoCreateEventsFromPlays,
  createEvent,
  deleteEvent,
  getEventForDate,
  listEvents,
  updateEvent,
} from "./events";

class MemStorage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(i: number): string | null {
    return Array.from(this.store.keys())[i] ?? null;
  }
  getItem(k: string): string | null {
    return this.store.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.store.set(k, v);
  }
  removeItem(k: string): void {
    this.store.delete(k);
  }
  clear(): void {
    this.store.clear();
  }
}

beforeEach(() => {
  const ls = new MemStorage();
  (globalThis as unknown as { localStorage: MemStorage }).localStorage = ls;
  (globalThis as unknown as { window: { localStorage: MemStorage } }).window = {
    localStorage: ls,
  };
});

describe("EVENT_TYPES", () => {
  it("exposes the canonical type list in priority order", () => {
    expect(EVENT_TYPES).toEqual([
      "wedding",
      "club",
      "corporate",
      "private",
      "other",
    ]);
  });
});

describe("createEvent (browser mode)", () => {
  it("persists and returns an event with an auto-incrementing id", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: "Cedar Hall",
      notes: null,
    });
    expect(e.id).toBeGreaterThan(0);
    expect(e.date).toBe("2026-05-02");
    expect(e.name).toBe("Sarah & Tom");
    expect(e.type).toBe("wedding");
    expect(e.venue).toBe("Cedar Hall");
    expect(e.notes).toBeNull();
    expect(e.created_at).toBeGreaterThan(0);
  });

  it("rejects malformed dates", async () => {
    await expect(
      createEvent({
        date: "5/2/2026",
        name: "Bad date",
        type: "wedding",
        venue: null,
        notes: null,
      }),
    ).rejects.toThrow();
  });

  it("rejects duplicate (date, name) pairs but allows two NULL-name rows on the same date", async () => {
    await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: null,
      notes: null,
    });
    await expect(
      createEvent({
        date: "2026-05-02",
        name: "Sarah & Tom",
        type: "club",
        venue: null,
        notes: null,
      }),
    ).rejects.toThrow();
    // NULL-name placeholder events on the same date are fine (SQLite
    // UNIQUE treats NULLs as distinct) — used by autoCreateEventsFromPlays.
    const a = await createEvent({
      date: "2026-05-02",
      name: null,
      type: "other",
      venue: null,
      notes: null,
    });
    const b = await createEvent({
      date: "2026-05-02",
      name: null,
      type: "other",
      venue: null,
      notes: null,
    });
    expect(a.id).not.toBe(b.id);
  });

  it("trims whitespace and normalizes blank strings to null", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "  Sarah & Tom  ",
      type: "wedding",
      venue: "   ",
      notes: "",
    });
    expect(e.name).toBe("Sarah & Tom");
    expect(e.venue).toBeNull();
    expect(e.notes).toBeNull();
  });

  it("normalizes unknown type strings to 'other'", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "Mystery gig",
      // @ts-expect-error — exercising the normalize path
      type: "barbecue",
      venue: null,
      notes: null,
    });
    expect(e.type).toBe("other");
  });
});

describe("listEvents", () => {
  beforeEach(async () => {
    await createEvent({
      date: "2024-06-15",
      name: "Old wedding",
      type: "wedding",
      venue: null,
      notes: null,
    });
    await createEvent({
      date: "2025-12-31",
      name: "NYE club",
      type: "club",
      venue: null,
      notes: null,
    });
    await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: null,
      notes: null,
    });
  });

  it("returns events sorted by date descending", async () => {
    const rows = await listEvents();
    expect(rows.map((r) => r.date)).toEqual([
      "2026-05-02",
      "2025-12-31",
      "2024-06-15",
    ]);
  });

  it("filters by date range (from + to are both inclusive)", async () => {
    const rows = await listEvents({ from: "2025-01-01", to: "2026-12-31" });
    expect(rows.map((r) => r.date)).toEqual(["2026-05-02", "2025-12-31"]);
  });

  it("filters by type", async () => {
    const rows = await listEvents({ type: "wedding" });
    expect(rows.map((r) => r.name)).toEqual(["Sarah & Tom", "Old wedding"]);
  });
});

describe("getEventForDate", () => {
  it("returns the matching event or null", async () => {
    await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: null,
      notes: null,
    });
    const hit = await getEventForDate("2026-05-02");
    expect(hit?.name).toBe("Sarah & Tom");
    const miss = await getEventForDate("2026-05-03");
    expect(miss).toBeNull();
  });
});

describe("updateEvent", () => {
  it("patches only the supplied fields", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: null,
      notes: null,
    });
    const patched = await updateEvent(e.id, {
      venue: "Cedar Hall",
      notes: "Bring extra cables",
    });
    expect(patched.id).toBe(e.id);
    expect(patched.name).toBe("Sarah & Tom"); // unchanged
    expect(patched.type).toBe("wedding"); // unchanged
    expect(patched.venue).toBe("Cedar Hall");
    expect(patched.notes).toBe("Bring extra cables");
  });

  it("can clear a field by passing an empty string", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: "Cedar Hall",
      notes: null,
    });
    const patched = await updateEvent(e.id, { venue: "" });
    expect(patched.venue).toBeNull();
  });

  it("rejects a rename that collides with another (date, name) row", async () => {
    await createEvent({
      date: "2026-05-02",
      name: "Sarah & Tom",
      type: "wedding",
      venue: null,
      notes: null,
    });
    const b = await createEvent({
      date: "2026-05-02",
      name: "Other event",
      type: "club",
      venue: null,
      notes: null,
    });
    await expect(
      updateEvent(b.id, { name: "Sarah & Tom" }),
    ).rejects.toThrow();
  });

  it("throws when the event id doesn't exist", async () => {
    await expect(updateEvent(9999, { venue: "x" })).rejects.toThrow();
  });
});

describe("deleteEvent", () => {
  it("removes the event from listEvents", async () => {
    const e = await createEvent({
      date: "2026-05-02",
      name: "Doomed",
      type: "other",
      venue: null,
      notes: null,
    });
    await deleteEvent(e.id);
    expect(await listEvents()).toHaveLength(0);
  });
});

describe("autoCreateEventsFromPlays (browser mode)", () => {
  it("is a no-op in browser mode (plays table only exists in Tauri)", async () => {
    const res = await autoCreateEventsFromPlays();
    expect(res.created).toBe(0);
  });
});
