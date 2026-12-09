import type { Stats } from "../core/types";

/** `graphTrue`: in the demo, accepted true pairs that only the graph suggested. */
export function StatsBar({ stats, graphTrue }: { stats: Stats; graphTrue?: number | null }) {
  const items: [string, number][] = [
    ["People in A", stats.people.A],
    ["People in B", stats.people.B],
    ["Open", stats.candidates.open],
    ["Accepted", stats.candidates.accepted],
    ["Rejected", stats.candidates.rejected],
    ["Found via graph", stats.candidates.viaGraph],
    ["Flags", stats.flags],
  ];
  if (graphTrue !== undefined && graphTrue !== null) items.splice(6, 0, ["True pairs only the graph found", graphTrue]);
  return (
    <dl className="stats" aria-label="Statistics">
      {items.map(([label, value]) => (
        <div key={label} className={label === "Found via graph" || label.startsWith("True pairs") ? "stat graph" : "stat"}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
