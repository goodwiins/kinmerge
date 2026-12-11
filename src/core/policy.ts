import { specificPlace } from "./score";
import type { Candidate, Db } from "./types";

/** Find all tied alternatives, even when the review queue is paginated. */
export function tiedAlternatives(db: Db, c: Candidate): string[] {
  if (c.status !== "open") return [];
  const rows = db.run(
    `MATCH (a:Person {id: $a})-[m:MAYBE_SAME {status:'open'}]->(b:Person)
     WHERE b.id <> $b AND m.score = $score
     RETURN b.id AS id, b.given AS given, b.surname AS surname, b.by AS born, b.dy AS died
     UNION ALL
     MATCH (a:Person)-[m:MAYBE_SAME {status:'open'}]->(b:Person {id: $b})
     WHERE a.id <> $a AND m.score = $score
     RETURN a.id AS id, a.given AS given, a.surname AS surname, a.by AS born, a.dy AS died`,
    { a: c.a.id, b: c.b.id, score: c.score.total },
  );
  return rows.map(r => `${r.given} ${r.surname} (${r.born ?? "?"}–${r.died ?? "?"}, ${r.id})`).sort();
}

type Facts = { death: number | null; place: string | null };
type Link = { id: string; role: string };

/** Only used in the experimental benchmark. Facts and kinship are immutable within a run. */
export function conservativePolicy(db: Db, mode: "attribute" | "graph") {
  const facts = new Map<string, Facts>();
  for (const p of db.run("MATCH (p:Person) RETURN p.id AS id, p.bp AS place, p.dy AS year, p.dd AS raw")) {
    const exact = !p.raw || /^(?:\d{1,2} )?(?:[A-Z]{3} )?\d{3,4}$/i.test(String(p.raw).trim()) &&
      !/^(ABT|BEF|AFT|CAL|EST|INT) /i.test(String(p.raw).trim());
    facts.set(p.id as string, {
      death: exact ? (p.year as number | null) ?? null : null,
      place: specificPlace(p.place as string | null),
    });
  }
  const corroborated = (a: string, b: string) => {
    const x = facts.get(a)!;
    const y = facts.get(b)!;
    return (x.death !== null && x.death === y.death) || (x.place !== null && x.place === y.place);
  };
  const relatives = new Map<string, Link[]>();
  const link = (from: string, id: string, role: string) => {
    if (!relatives.has(from)) relatives.set(from, []);
    relatives.get(from)!.push({ id, role });
  };
  const trusted = new Map<string, string>();
  if (mode === "graph") {
    for (const row of db.run("MATCH (x:Person)-[r:PARENT_OF|SPOUSE_OF]->(y:Person) RETURN x.id AS x, y.id AS y, type(r) AS role")) {
      const x = row.x as string;
      const y = row.y as string;
      link(x, y, row.role === "PARENT_OF" ? "child" : "spouse");
      link(y, x, row.role === "PARENT_OF" ? "parent" : "spouse");
    }
    // An injected or pre-existing decision needs independent evidence before it
    // can vouch for another match. This prevents two spouses proving each other.
    for (const r of db.run(`MATCH (a:Person)-[m:MAYBE_SAME {status: 'accepted'}]->(b:Person)
      WHERE m.needsReview IS NULL RETURN a.id AS a, b.id AS b`)) {
      if (corroborated(r.a as string, r.b as string)) trusted.set(r.a as string, r.b as string);
    }
  }
  function supported(a: string, b: string): boolean {
    if (corroborated(a, b)) return true;
    return (relatives.get(a) ?? []).some(x => trusted.has(x.id) &&
      relatives.get(b)?.some(y => y.id === trusted.get(x.id) && y.role === x.role));
  }

  // Read scalar scores for the entire eligible graph each pass. Accepting one
  // person may rescore a relative or remove a rival beyond the visible page.
  function eligible(threshold: number) {
    const rows = db.run(`MATCH (a:Person)-[m:MAYBE_SAME {status:'open'}]->(b:Person)
      WHERE m.score >= $threshold ${mode === "attribute" ? "AND m.source = 'name'" : ""}
      RETURN a.id AS a, b.id AS b, m.score AS score ORDER BY score DESC, a, b`, { threshold });
    const best = new Map<string, number>();
    const ties = new Set<string>();
    for (const r of rows) {
      for (const id of [r.a, r.b] as string[]) {
        if (!best.has(id)) best.set(id, r.score as number);
        else if (best.get(id) === r.score) ties.add(id);
      }
    }
    return rows.filter(r => [r.a, r.b].every(id => !ties.has(id as string) && best.get(id as string) === r.score))
      .map(r => ({ a: r.a as string, b: r.b as string }))
      .filter(({ a, b }) => supported(a, b));
  }
  return { eligible, trusted };
}
