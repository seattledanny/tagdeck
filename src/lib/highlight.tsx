/**
 * Underline-highlight matches of a query token inside a string. Returns an
 * array of React nodes — pass them as children of a `<span>` to render.
 *
 * Used by the library table's artist/title/album cells so typing "Lady"
 * in the search instantly underlines every "Lady" in the visible rows
 * (CrateScrape pattern).
 */
import type { ReactNode } from "react";

const ACCENT = "var(--color-accent)";

export function highlightTokens(text: string, query: string): ReactNode {
  if (!text) return text;
  const q = query.trim().toLowerCase();
  if (!q) return text;

  // Split the query into tokens (whitespace separated). Each token
  // becomes a substring we underline anywhere it appears.
  const tokens = q.split(/\s+/).filter((t) => t.length >= 1);
  if (tokens.length === 0) return text;

  // Build a regex like /(token1|token2|token3)/ig — case insensitive.
  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "ig");

  const parts: ReactNode[] = [];
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index));
    }
    parts.push(
      <span
        key={idx++}
        style={{
          textDecoration: "underline",
          textDecorationColor: ACCENT,
          textDecorationThickness: 1.5,
          textUnderlineOffset: 3,
        }}
      >
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
    if (re.lastIndex === m.index) re.lastIndex++; // safety
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
