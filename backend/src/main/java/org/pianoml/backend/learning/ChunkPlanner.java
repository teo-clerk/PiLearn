package org.pianoml.backend.learning;

import org.pianoml.backend.profile.SkillLevel;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Decides what the learner practises, and in what size pieces.
 *
 * <p>The worker segments a score musically — by phrase and cadence — which is the right
 * unit for someone who can already play. It is the wrong unit for a complete novice, for
 * whom a four-bar phrase is not one thing to learn but four. So a beginner's plan
 * subdivides those phrases, and closes with a whole-piece assembly run.
 *
 * <p>The final assembly rung is the ONLY whole-piece unit, and that is deliberate. There
 * used to be a second one leading the plan — a rhythm warm-up over every bar in the score
 * — which on a 96-bar piece opened the learner's first session with a single exercise
 * asking them to tap 945 notes without stopping. Rhythm is a stage of each drill now, over
 * that drill's own bar or two; see {@link StageLadderBuilder}. Assembly survives because
 * playing the piece end to end is genuinely a whole-piece task, it comes last, after every
 * bar in it has been drilled, and it is reached by growing sections rather than in one
 * jump from a single bar.
 *
 * <p>Subdividing here rather than in the worker is deliberate: chunk boundaries need
 * musical analysis and belong with music21, but how finely to slice them is a pedagogical
 * choice that depends on who is asking, which the worker does not know.
 *
 * <p>The per-level cap overrides the musical boundary rather than deferring to it. A
 * phrase is a musical unit, not a learnable one, and the worker will happily emit a
 * twenty-bar line as a single phrase — which arrived as one exercise of 219 notes for
 * every level that had no cap. Where the two disagree, the learner wins.
 */
@Component
public class ChunkPlanner {

  /**
   * How many measures a single drill may cover, by level.
   *
   * <p>A ceiling, not a target: the worker's phrase is used when it is shorter, and cut
   * when it is longer. It used to be applied only to the two beginner levels, with
   * everyone else taking the phrase whatever its length — so a twenty-bar unbroken line
   * arrived as one exercise of 219 notes for anybody who was not a self-declared novice,
   * which is most people, including everyone who has not answered the questionnaire.
   *
   * <p>ADVANCED is uncapped deliberately. Someone who sight-reads already works in
   * phrases, and cutting a long line into eight-bar pieces for them removes the only
   * structure they were using.
   */
  private static final int BEGINNER_0_MEASURES = 1;
  private static final int BEGINNER_1_MEASURES = 2;
  private static final int INTERMEDIATE_MEASURES = 8;

  /**
   * How many more bars each assembly rung adds, and how many rungs there may be.
   *
   * The assembly used to be one unit covering the entire score. On a twenty-bar piece
   * drilled a bar at a time, that made the plan's last exercise 219 notes in an unbroken
   * run, straight after exercises of eight — the same mistake the whole-piece rhythm unit
   * was, at the other end of the plan. Nobody takes a step that size, and a last exercise
   * nobody takes is a plan that is never finished.
   *
   * <p>The bound on the count is what keeps a long score sane: 96 bars in four-bar rungs
   * would be twenty-four assembly units, a second roadmap bolted onto the first. Past the
   * bound the step widens instead.
   */
  private static final int ASSEMBLY_STEP_MEASURES = 4;
  private static final int MAX_ASSEMBLY_UNITS = 5;

  public List<PracticeUnit> plan(
      List<ScoreDocumentChunk> documentChunks, int measureCount, SkillLevel level) {

    List<PracticeUnit> units = new ArrayList<>();
    int ordinal = 0;

    boolean wholePieceFraming = level == SkillLevel.BEGINNER_0 && measureCount > 0;

    for (ScoreDocumentChunk chunk : documentChunks) {
      for (int[] range : subdivide(chunk, level)) {
        units.add(new PracticeUnit(
            ordinal++, range[0], range[1], chunk.difficulty(),
            label(chunk, range, documentChunks.size()), PracticeUnit.Kind.DRILL));
      }
    }

    if (wholePieceFraming) {
      units.addAll(assemblyLadder(ordinal, measureCount));
    }

    return units;
  }

  /**
   * Join the piece up, a few bars at a time, ending on the whole thing.
   *
   * <p>Every rung starts at bar 1 and reaches further than the last, which is what
   * chaining is: the learner plays what they can already play and adds to it. Cutting the
   * assembly into independent sections instead would just be the drills again, and
   * skipping it entirely would leave someone who can play every bar of a piece unable to
   * play the piece.
   */
  private List<PracticeUnit> assemblyLadder(int firstOrdinal, int measureCount) {
    int step = Math.max(
        ASSEMBLY_STEP_MEASURES,
        (int) Math.ceil((double) measureCount / MAX_ASSEMBLY_UNITS));

    List<PracticeUnit> units = new ArrayList<>();
    int ordinal = firstOrdinal;

    for (int end = step; end < measureCount; end += step) {
      units.add(new PracticeUnit(
          ordinal++, 0, end - 1, 1.0,
          "Join up bars 1-" + end, PracticeUnit.Kind.ASSEMBLY));
    }

    units.add(new PracticeUnit(
        ordinal, 0, measureCount - 1, 1.0,
        "Put it together", PracticeUnit.Kind.ASSEMBLY));
    return units;
  }

  /**
   * Split one musical chunk into drill-sized ranges.
   *
   * <p>A beginner gets bars. An intermediate player keeps the phrase — up to the point
   * where a "phrase" stops being one thing to learn, which is where the cap cuts it.
   */
  private List<int[]> subdivide(ScoreDocumentChunk chunk, SkillLevel level) {
    int span = maxMeasures(level);
    List<int[]> ranges = new ArrayList<>();

    if (span <= 0 || chunk.endMeasure() < chunk.startMeasure()) {
      ranges.add(new int[] {chunk.startMeasure(), chunk.endMeasure()});
      return ranges;
    }

    for (int start = chunk.startMeasure(); start <= chunk.endMeasure(); start += span) {
      ranges.add(new int[] {start, Math.min(start + span - 1, chunk.endMeasure())});
    }
    return ranges;
  }

  /** 0 means "do not subdivide" — keep the worker's musical boundary at any length. */
  private int maxMeasures(SkillLevel level) {
    return switch (level) {
      case BEGINNER_0 -> BEGINNER_0_MEASURES;
      case BEGINNER_1 -> BEGINNER_1_MEASURES;
      case INTERMEDIATE -> INTERMEDIATE_MEASURES;
      case ADVANCED -> 0;
    };
  }

  /**
   * Name the unit for the learner.
   *
   * <p>Bar numbers, not chunk ordinals: "Bars 5-6" is something they can find on the page,
   * whereas "Chunk 3 part 2" is an implementation detail leaking into the UI. The phrase
   * label is kept alongside when the piece has more than one phrase, so a subdivided
   * range still says which phrase it came from.
   */
  private String label(ScoreDocumentChunk chunk, int[] range, int totalChunks) {
    String bars = range[0] == range[1]
        ? "Bar " + (range[0] + 1)
        : "Bars " + (range[0] + 1) + "-" + (range[1] + 1);

    boolean subdivided = range[0] != chunk.startMeasure() || range[1] != chunk.endMeasure();
    if (!subdivided || totalChunks <= 1 || chunk.label() == null || chunk.label().isBlank()) {
      return bars;
    }
    return bars + " · " + chunk.label();
  }
}
