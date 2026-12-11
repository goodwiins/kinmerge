import { PERSON, toScorePerson } from "./match";
import { scorePair, specificPlace } from "./score";
import type { Candidate, Db, Row } from "./types";

/** Find all tied alternatives, even when the review queue is paginated. */
export function tiedAlternatives(db: Db, c: Candidate) {
  if (c.status !== "open") return {};
  const rows = db.run(
    `MATCH (a:Person {id: $a})-[m:MAYBE_SAME {status:'open'}]->(b:Person)
     WHERE b.id <> $b AND m.score = $score
     RETURN a.id AS leftId, b.id AS rightId, b.id AS id, b.given AS given, b.surname AS surname, b.by AS born, b.dy AS died
     UNION ALL
     MATCH (a:Person)-[m:MAYBE_SAME {status:'open'}]->(b:Person {id: $b})
     WHERE a.id <> $a AND m.score = $score
     RETURN a.id AS leftId, b.id AS rightId, a.id AS id, a.given AS given, a.surname AS surname, a.by AS born, a.dy AS died`,
    { a: c.a.id, b: c.b.id, score: c.score.total },
  );
  const labels: Record<string, string> = {};
  for (const r of rows) {
    labels[`${r.leftId}|${r.rightId}`] = `${r.given} ${r.surname} (${r.born ?? "?"}–${r.died ?? "?"}, ${r.id})`;
  }
  return { tiedAlternatives: Object.keys(labels).sort(), alternativeLabels: labels };
}

type Facts = { death: number | null; place: string | null };
type Link = { id: string; role: string };

/** Only used in the experimental benchmark. Facts and kinship are immutable within a run. */
export function conservativePolicy(db: Db, mode: "attribute" | "graph", limited: ReadonlySet<string>) {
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

  // Legacy stored scores include fuzzy relatives, even on name seeds.
  // Attribute-only evaluation must rank the raw records without that context.
  const attributes = new Map<string, number>();
  if (mode === "attribute") {
    for (const r of db.run(`MATCH (a:Person)-[:MAYBE_SAME {status:'open',source:'name'}]->(b:Person)
      RETURN ${PERSON("a")} AS a, ${PERSON("b")} AS b`)) {
      const a = toScorePerson(r.a as Row);
      const b = toScorePerson(r.b as Row);
      attributes.set(`${a.id}|${b.id}`, scorePair(a, b, [], []).total);
    }
  }

  // Read scalar scores for the entire eligible graph each pass. Accepting one
  // person may rescore a relative or remove a rival beyond the visible page.
  function eligible(threshold: number) {
    const rows = db.run(`MATCH (a:Person)-[m:MAYBE_SAME {status:'open'}]->(b:Person)
      WHERE ${mode === "attribute" ? "m.source = 'name'" : "m.score >= $threshold"}
      RETURN a.id AS a, b.id AS b, m.score AS score`, { threshold })
      .map(r => ({
        a: r.a as string, b: r.b as string,
        score: mode === "attribute" ? attributes.get(`${r.a}|${r.b}`)! : r.score as number,
      }))
      .filter(r => r.score >= threshold)
      .sort((x, y) => y.score - x.score);
    const best = new Map<string, number>();
    const ties = new Set<string>();
    for (const r of rows) {
      for (const id of [r.a, r.b]) {
        if (!best.has(id)) best.set(id, r.score);
        else if (best.get(id) === r.score) ties.add(id);
      }
    }
    // A truncated search can hide a tied or stronger rival. Keep the visible
    // candidates in the ranking, but leave both endpoints for manual review.
    return rows.filter(r => [r.a, r.b].every(id => !limited.has(id) && !ties.has(id) && best.get(id) === r.score))
      .filter(({ a, b }) => supported(a, b));
  }
  return { eligible, trusted };
}
