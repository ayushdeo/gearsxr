// Review sets (roadmap milestone 1.7): a fixed list of events from one
// trajectory that several people review independently, so their decisions can
// be compared (Cohen's kappa) and pooled into a reviewed data set.
//
// A set names its events by chapter id (chapterStore.chapterId), which is stable
// for a given file, detector version and detector options. Loading a set in the
// viewer applies its detector options and shows only its events.

import type { DetectOptions } from "./chapterDetect";

export interface ReviewSet {
  format: "gearsxr-review-set";
  version: 1;
  name: string;
  createdAt: string;
  trajectory: { name: string; sha256: string | null; numAtoms: number; numFrames: number };
  detector: { name: string; version: number; options: DetectOptions };
  /** How the events were chosen, in words. */
  sampling: string;
  /** Chapter ids, in frame order. */
  events: string[];
}

/** The set, or null when the text is not a review set. */
export function parseReviewSet(text: string): ReviewSet | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  const set = doc as Partial<ReviewSet>;
  if (set?.format !== "gearsxr-review-set" || set.version !== 1) return null;
  if (!Array.isArray(set.events) || !set.events.every((id) => typeof id === "string")) return null;
  if (!set.detector?.options || !set.trajectory) return null;
  return set as ReviewSet;
}
