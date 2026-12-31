import { OMISSION } from "@attention/content-reader";
import { corpus } from "./public-geometry.js";
import { execute, type Observation, type Program } from "./program.js";

// Replay the exact UTF-16 offsets from the public Chinese benchmark without
// shipping its article text, links or expected strings to the learning process.
// This tests window allocation; the live HTML replay separately tests the DOM.
export function replayLandmarks(program: Program) {
  const hits = new Set<string>();
  let displaced = 0;
  let total = 0;
  for (const [i, row] of corpus.entries()) {
    const body = "文".repeat(row.length);
    const source: Observation = {
      body, footer: null,
      original: row.ranges.map(([a, b]) => body.slice(a, b)).join(OMISSION),
      ranges: row.ranges.map(([start, end]) => ({ start, end })),
      signals: row.signals.map(([op, start, end, flag]) => ({ op, start, end, covered: flag === 1 })),
    };
    let ranges = source.ranges;
    const choice = execute(program, source, spans => { ranges = spans; });
    displaced += choice.lost;
    for (const [j, alternatives] of row.landmarks.entries()) {
      total++;
      if (alternatives.some(([a, b]) => ranges.some(r => r.start <= a && r.end >= b))) {
        hits.add(i + "/" + j);
      }
    }
  }
  return { hits, total, displaced };
}

export function publicAudit(candidate: Program, controls: Program[]) {
  const after = replayLandmarks(candidate);
  const known = new Set(controls.flatMap(p => [...replayLandmarks(p).hits]));
  const lost = [...known].filter(id => !after.hits.has(id));
  return { hits: after.hits.size, total: after.total, lost, displaced: after.displaced };
}
