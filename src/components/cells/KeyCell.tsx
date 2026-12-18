import { getKeyColor } from "../../lib/colors";

export function KeyCell({ keyStr }: { keyStr: string }) {
  const color = getKeyColor(keyStr);
  if (!keyStr) {
    return <span className="text-[var(--color-text-dim)]">—</span>;
  }
  return (
    <span
      style={{
        color: color ?? "var(--color-text-dim)",
        fontFamily: "var(--font-mono)",
        fontWeight: 700,
        fontSize: 13,
        letterSpacing: 0.5,
      }}
    >
      {keyStr}
    </span>
  );
}
