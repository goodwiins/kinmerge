import type { Neighbourhood, PersonView, Role } from "../core/types";
import { fullName, lifespan } from "./format";

// One family neighbourhood: parents above, the person in the centre,
// spouses beside, children below. Relatives already matched in the other
// tree are drawn in the green accent.

const W = 400;
const H = 250;
const NW = 104;
const ROW_Y = 30; // centre of the bottom row, measured from the bottom edge
const NH = 38;
const MAX_ROW = 3;

type Rel = Neighbourhood["relatives"][number];

const isParent = (r: Role) => r === "father" || r === "mother" || r === "parent";

function spread(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (W * (i + 1)) / (n + 1));
}

function short(p: PersonView): string {
  const name = `${p.given.split(" ")[0] ?? ""} ${p.surname}`.trim() || "(no name)";
  return name.length > 14 ? `${name.slice(0, 13)}…` : name;
}

function Node({ x, y, p, kind }: { x: number; y: number; p: PersonView; kind: string }) {
  return (
    <g transform={`translate(${x},${y})`} className={`node ${kind}`}>
      <title>{`${fullName(p)} ${lifespan(p)}`.trim()}</title>
      <rect x={-NW / 2} y={-NH / 2} width={NW} height={NH} rx={7} />
      <text y={-3}>{short(p)}</text>
      <text y={12} className="sub">
        {lifespan(p) || "dates unknown"}
      </text>
    </g>
  );
}

export function NeighbourhoodSvg({ hood, side }: { hood: Neighbourhood; side: string }) {
  const parents = hood.relatives.filter((r) => isParent(r.role));
  const spouses = hood.relatives.filter((r) => r.role === "spouse").slice(0, 2);
  const children = hood.relatives.filter((r) => r.role === "child");
  const shownChildren = children.slice(0, MAX_ROW);
  const hiddenChildren = children.length - shownChildren.length;

  const cy = 118;
  const cx = spouses.length ? W / 2 - 70 : W / 2;
  const sx = W / 2 + 80;
  const kind = (r: Rel) => (r.matchedInOtherTree ? "matched" : "plain");
  const matched = hood.relatives.filter((r) => r.matchedInOtherTree).length;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="hood"
      role="img"
      aria-label={`${side}: family of ${fullName(hood.person)}. ${parents.length} parents, ${spouses.length} spouses, ${children.length} children, ${matched} already matched in the other tree.`}
    >
      {parents.slice(0, MAX_ROW).map((_, i, row) => (
        <line key={`pl${i}`} x1={spread(row.length)[i]} y1={22 + NH / 2} x2={cx} y2={cy - NH / 2} className="edge" />
      ))}
      {spouses.map((_, i) => (
        <line key={`sl${i}`} x1={cx + NW / 2} y1={cy} x2={sx - NW / 2} y2={cy + (i - (spouses.length - 1) / 2) * 46} className="edge spouse" />
      ))}
      {shownChildren.map((_, i) => (
        <line key={`cl${i}`} x1={cx} y1={cy + NH / 2} x2={spread(shownChildren.length)[i]} y2={H - ROW_Y - NH / 2} className="edge" />
      ))}
      {parents.slice(0, MAX_ROW).map((r, i, row) => (
        <Node key={`p${r.person.id}`} x={spread(row.length)[i]} y={22} p={r.person} kind={kind(r)} />
      ))}
      {spouses.map((r, i) => (
        <Node key={`s${r.person.id}`} x={sx} y={cy + (i - (spouses.length - 1) / 2) * 46} p={r.person} kind={kind(r)} />
      ))}
      <Node x={cx} y={cy} p={hood.person} kind="center" />
      {shownChildren.map((r, i) => (
        <Node key={`c${r.person.id}`} x={spread(shownChildren.length)[i]} y={H - ROW_Y} p={r.person} kind={kind(r)} />
      ))}
      {hiddenChildren > 0 && (
        <text x={W - 4} y={H - 2} className="more" textAnchor="end">
          +{hiddenChildren} more children
        </text>
      )}
      {hood.relatives.length === 0 && (
        <text x={W / 2} y={cy + 44} className="more" textAnchor="middle">
          No recorded relatives
        </text>
      )}
    </svg>
  );
}
