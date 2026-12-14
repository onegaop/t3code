import { graphemeSegments } from "unicode-segmenter/grapheme";

export function graphemePrefix(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;

  // Include the code point at the cut without copying a potentially huge tail.
  let end = 0;
  for (const { index, segment } of graphemeSegments(text.slice(0, limit + 2))) {
    // A segmenter can put a dependent vowel sign (Myanmar ါ) in its own cluster.
    if (!/^\p{M}/u.test(segment)) end = index;
    if (index + segment.length > limit) break;
  }
  return text.slice(0, end);
}
