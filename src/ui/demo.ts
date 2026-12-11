// The guided demo pairs (public/demo, seed 1). docs/DEMO-SCRIPT.md tells the story and
// tests/demo-story.test.ts checks it; change all three together.
export const DEMO = {
  richard: "A:I47|B:I1014", // Richard Baker (1857-1913)
  mary: "A:I61|B:I1176", // his wife: Mary Holt in tree A, Mary Baker in tree B
  cousin: "A:I65|B:I1024", // same birth year, different death years
  george: "A:I65|B:I1075", // their son George Baker (1894-1939)
  margaret: "A:I115|B:I1022", // George's wife: Margaret Taylor in tree A, Margaret Baker in tree B
} as const;
