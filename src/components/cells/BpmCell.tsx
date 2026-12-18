import { getBpmColor } from "../../lib/colors";

export function BpmCell({ bpm }: { bpm: number | null }) {
  const color = getBpmColor(bpm);
  if (!bpm) {
    return (
      <span className="tabular text-[var(--color-text-dim)] text-center block">
        —
      </span>
    );
  }
  return (
    <span
      className="tabular text-center block"
      style={{
        color,
        fontFamily: "var(--font-display)",
        fontSize: 15,
        lineHeight: 1,
      }}
    >
      {bpm.toFixed(0)}
    </span>
  );
}
