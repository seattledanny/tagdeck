import { getEnergyColor } from "../../lib/colors";

export function EnergyCell({ energy }: { energy: number | null }) {
  if (!energy) {
    return <span className="text-[var(--color-text-dim)]">—</span>;
  }
  const color = getEnergyColor(energy);
  return (
    <span
      style={{ background: color }}
      className="inline-flex items-center justify-center
                 w-[26px] h-[20px] rounded-md
                 text-[11px] font-bold text-[#1a120a] tabular"
    >
      {energy}
    </span>
  );
}
