package org.pianoml.backend.learning;

/**
 * A planned practice unit — a measure range plus what it is FOR.
 *
 * <p>Sits between the worker's musical chunks and the roadmap's chunks. The worker
 * segments a score by phrase and cadence; a complete novice needs one bar at a time, and
 * needs to play the piece end to end once they can play its parts. Both are measure
 * ranges, so they share a type, and {@link Kind} carries the difference.
 */
public record PracticeUnit(
    int ordinal, int startMeasure, int endMeasure, double difficulty, String label, Kind kind) {

  public enum Kind {
    /**
     * A short range drilled hands-separate then together. The bulk of the work.
     *
     * <p>For a complete novice this opens with a rhythm stage over the same bars — there
     * is no separate rhythm unit, because one that covered the whole score produced a
     * first exercise nobody could finish.
     */
    DRILL,

    /** The whole piece again, run end to end while the tempo climbs. */
    ASSEMBLY
  }

  public int measureCount() {
    return endMeasure - startMeasure + 1;
  }
}
