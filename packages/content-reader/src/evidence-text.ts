// Public reader contract: 12,000 UTF-16 units, including omission markers.
export const MAX_DOCUMENT_TEXT = 12_000;
export const OMISSION = "\n[…中间内容省略…]\n";
export interface EvidenceWindows {
  text: string;
  ranges: readonly { start: number; end: number }[];
}
export type WindowObserver = (windows: EvidenceWindows) => void;
const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

function chineseProse(text: string, language: string): boolean {
  // Include mixed Chinese/Latin writing, but leave predominantly source code
  // and non-Chinese pages on their existing leading-window policy.
  if (/^(?:ja|ko)(?:-|$)/iu.test(language)) return false;
  const ratio = /^zh(?:-|$)/iu.test(language) ? 20 : 6;
  let count = 0;
  for (const char of text) {
    if (/\p{Script=Han}/u.test(char) && ++count * ratio >= text.length) return true;
  }
  return false;
}

// Trim inwards so adjoining excerpts never overlap. Prefer full sentences;
// even a run with no punctuation must not split a surrogate or emoji sequence.
function boundary(text: string, offset: number, start: boolean, segments: Intl.Segments): number {
  const left = start ? offset : offset - 100;
  const chunk = text.slice(left, left + 100);
  const stops = [...chunk.matchAll(/[。！？!?][”」』’）]?/gu)];
  const stop = start ? stops[0] : stops.at(-1);
  const desired = stop ? left + stop.index + stop[0].length : offset;
  const unit = segments.containing(start ? desired - 1 : desired);
  if (!unit) return desired;
  return start ? unit.index + unit.segment.length : unit.index;
}

/** Apply only after selection. Disagreement checks still compare source text,
 * never the omission markers or stitched fragments. */
export function evidenceText(text: string, language = "", observe?: WindowObserver): string {
  if (text.length <= MAX_DOCUMENT_TEXT) return text;
  const segments = graphemes.segment(text);
  if (!chineseProse(text, language)) {
    return text.slice(0, segments.containing(MAX_DOCUMENT_TEXT)?.index ?? MAX_DOCUMENT_TEXT);
  }
  const windows = text.length > MAX_DOCUMENT_TEXT * 2 ? 5 : 3;
  const size = Math.floor((MAX_DOCUMENT_TEXT - (windows - 1) * OMISSION.length) / windows);
  // Three-window articles often establish definitions in the first section.
  // Shift up to 1/8 of the final window to that lead without moving the middle
  // or overlapping windows on articles barely over the limit.
  const lead = windows === 3 ? Math.min(Math.floor(size / 8), Math.floor((text.length - MAX_DOCUMENT_TEXT) / 4)) : 0;
  const parts: string[] = [];
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < windows; i++) {
    const offset = Math.floor((text.length - size) * i / (windows - 1));
    const from = i === 0 ? 0 : boundary(text, offset + (i === windows - 1 ? lead : 0), true, segments);
    const to = i === windows - 1 ? text.length : boundary(text, offset + size + (i === 0 ? lead : 0), false, segments);
    const part = text.slice(from, to).trim();
    if (part) {
      parts.push(part);
      if (observe) ranges.push({ start: from, end: to });
    }
  }
  if (observe && ranges.length === windows) observe({ text, ranges });
  return parts.join(OMISSION);
}
