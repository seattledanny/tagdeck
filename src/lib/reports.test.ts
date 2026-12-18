import { describe, expect, it } from "vitest";
import { REPORT_CATALOG, toCsv, type ReportResult } from "./reports";

function makeReport(
  headers: string[],
  rows: Array<Record<string, string | number | null>>,
): ReportResult {
  return {
    name: "test",
    headers,
    rows,
    generated_at: 1700000000000,
    date_range: null,
  };
}

describe("REPORT_CATALOG", () => {
  it("has every report name unique", () => {
    const names = REPORT_CATALOG.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("flags which reports need history data", () => {
    const needsHistory = REPORT_CATALOG.filter((r) => r.needsHistory);
    expect(needsHistory.length).toBeGreaterThan(0);
    const standalone = REPORT_CATALOG.filter((r) => !r.needsHistory);
    expect(standalone.length).toBeGreaterThan(0);
  });
});

describe("toCsv — escaping", () => {
  it("escapes commas by quoting", () => {
    const r = makeReport(["a", "b"], [{ a: "x", b: "with, comma" }]);
    expect(toCsv(r)).toBe('a,b\nx,"with, comma"\n');
  });

  it("escapes double-quotes by doubling them", () => {
    const r = makeReport(["a"], [{ a: 'has "quote"' }]);
    expect(toCsv(r)).toBe('a\n"has ""quote"""\n');
  });

  it("escapes newlines by quoting", () => {
    const r = makeReport(["a"], [{ a: "line1\nline2" }]);
    expect(toCsv(r)).toBe('a\n"line1\nline2"\n');
  });

  it("renders null as empty field", () => {
    const r = makeReport(["a", "b"], [{ a: "x", b: null }]);
    expect(toCsv(r)).toBe("a,b\nx,\n");
  });

  it("preserves order based on the headers array", () => {
    const r = makeReport(
      ["b", "a"],
      [{ a: "1", b: "2" }],
    );
    expect(toCsv(r)).toBe("b,a\n2,1\n");
  });

  it("handles numeric values without quoting", () => {
    const r = makeReport(["count"], [{ count: 42 }]);
    expect(toCsv(r)).toBe("count\n42\n");
  });

  it("emits header + zero rows when empty", () => {
    const r = makeReport(["a", "b"], []);
    expect(toCsv(r)).toBe("a,b\n");
  });

  it("handles missing keys in a row as empty", () => {
    const r = makeReport(["a", "b", "c"], [{ a: "x" }]);
    expect(toCsv(r)).toBe("a,b,c\nx,,\n");
  });
});
