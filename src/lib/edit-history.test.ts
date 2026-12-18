import { describe, expect, it } from "vitest";
import {
  describeBatch,
  PATH_FIELD,
  type HistoryBatch,
  type HistoryEntry,
} from "./edit-history";

function entry(partial: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: 1,
    batch_id: "b1",
    ts: 1000,
    path: "/x/a.mp3",
    field: "genre",
    old_value: null,
    new_value: "House",
    source: "bulk",
    undone: 0,
    ...partial,
  };
}

function batch(partial: Partial<HistoryBatch>): HistoryBatch {
  return {
    batch_id: "b1",
    ts: 1000,
    source: "bulk",
    entries: [entry({})],
    fully_undone: false,
    ...partial,
  };
}

describe("describeBatch", () => {
  it("summarizes a single-field bulk edit", () => {
    const b = batch({
      entries: [
        entry({ id: 1, field: "genre" }),
        entry({ id: 2, field: "genre", path: "/x/b.mp3" }),
      ],
    });
    expect(describeBatch(b)).toBe("Set genre on 2 tracks");
  });

  it("summarizes two distinct fields", () => {
    const b = batch({
      source: "autofill",
      entries: [
        entry({ id: 1, field: "year", new_value: "2015" }),
        entry({ id: 2, field: "genre", new_value: "House" }),
      ],
    });
    expect(describeBatch(b)).toBe("Autofilled year + genre on 2 tracks");
  });

  it("summarizes 3+ fields as a count", () => {
    const b = batch({
      entries: [
        entry({ id: 1, field: "year" }),
        entry({ id: 2, field: "genre" }),
        entry({ id: 3, field: "album" }),
      ],
    });
    expect(describeBatch(b)).toBe("Set 3 fields on 3 tracks");
  });

  it("summarizes renames", () => {
    const b = batch({
      source: "rename",
      entries: [
        entry({ id: 1, field: PATH_FIELD, old_value: "/x/a.mp3", new_value: "/x/b.mp3" }),
      ],
    });
    expect(describeBatch(b)).toBe("Renamed 1 track");
  });

  it("summarizes an undo batch", () => {
    const b = batch({
      source: "undo",
      entries: [entry({ id: 1, source: "undo" })],
    });
    expect(describeBatch(b)).toBe("Reverted 1 track");
  });
});
