import type { PersonView } from "../core/types";

export function fullName(p: PersonView): string {
  // Show the suffix ("Jr.", "Sr.") so a father and son with the same name can be told apart.
  const name = [p.given, p.surname, p.nameSuffix ?? ""].map((s) => s.trim()).filter(Boolean).join(" ");
  return name || "(no name)";
}

export function lifespan(p: PersonView): string {
  if (p.birthYear === null && p.deathYear === null) return "";
  return `${p.birthYear ?? "?"}–${p.deathYear ?? ""}`;
}

export function personLabel(p: PersonView): string {
  const span = lifespan(p);
  return span ? `${fullName(p)} (${span})` : fullName(p);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export function signed(x: number): string {
  return `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}`;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Cell text for a Cypher result value. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}
