package org.pianoml.backend.learning;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.pianoml.backend.profile.SkillLevel;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * How finely the piece is sliced, and for whom.
 *
 * <p>The property that matters: a complete novice never gets a practice unit larger than
 * one bar, and an experienced player never has their phrases cut up. Both failures are
 * silent — the roadmap still renders — and both make it useless.
 */
class ChunkPlannerTest {

  private ChunkPlanner planner;

  @BeforeEach
  void setUp() {
    planner = new ChunkPlanner();
  }

  /** Two four-bar phrases: bars 0-3 and 4-7. */
  private List<ScoreDocumentChunk> twoPhrases() {
    return List.of(
        new ScoreDocumentChunk("c0", 0, 0, 3, 4, 3.0, "PHRASE", "Opening", "CADENCE",
            List.of(), List.of()),
        new ScoreDocumentChunk("c1", 1, 4, 7, 4, 6.0, "PHRASE", "Answer", "CADENCE",
            List.of(), List.of()));
  }

  @Test
  @DisplayName("BEGINNER_0 gets one bar at a time")
  void beginnerZeroGetsSingleBars() {
    var drills = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_0).stream()
        .filter(u -> u.kind() == PracticeUnit.Kind.DRILL)
        .toList();

    assertThat(drills).hasSize(8);
    assertThat(drills).allSatisfy(unit -> assertThat(unit.measureCount()).isEqualTo(1));
  }

  @Test
  @DisplayName("BEGINNER_0 ends with an assembly run over the whole piece")
  void beginnerZeroEndsWithAssembly() {
    var units = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_0);

    assertThat(units.get(units.size() - 1).kind()).isEqualTo(PracticeUnit.Kind.ASSEMBLY);
    assertThat(units.get(units.size() - 1).measureCount()).isEqualTo(8);
  }

  /**
   * The regression this replaces. A whole-piece rhythm unit was emitted before any pitch
   * work, so a 96-bar piece opened on a single exercise asking the learner to tap 945
   * notes in one unbroken run — before they had played a single bar. Rhythm is now stage
   * zero of each drill, over that drill's own one or two bars.
   */
  @Test
  @DisplayName("nothing spans the whole piece until every drill is done")
  void nothingWholePieceLeadsTheBeginnerPlan() {
    var units = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_0);

    int firstAssembly = -1;
    for (int i = 0; i < units.size(); i++) {
      if (units.get(i).kind() == PracticeUnit.Kind.ASSEMBLY) {
        firstAssembly = i;
        break;
      }
    }

    assertThat(firstAssembly).isPositive();
    assertThat(units.subList(0, firstAssembly))
        .allSatisfy(unit -> assertThat(unit.measureCount()).isEqualTo(1));
  }

  // ── Joining the piece up ───────────────────────────────────────────────────

  private List<PracticeUnit> assemblyUnits(List<ScoreDocumentChunk> chunks, int measures) {
    return planner.plan(chunks, measures, SkillLevel.BEGINNER_0).stream()
        .filter(u -> u.kind() == PracticeUnit.Kind.ASSEMBLY)
        .toList();
  }

  /**
   * The exercise actually reported. A complete novice practising a twenty-bar piece one
   * bar at a time was then handed a single "Put it together" covering all twenty — 219
   * notes, unbroken, straight after exercises of eight. It is the same mistake the
   * whole-piece rhythm unit was, at the other end of the plan: the step from what they
   * have done to what is asked is too big to take, and nobody takes it.
   */
  @Test
  @DisplayName("the piece is joined up in growing sections, not in one jump")
  void assemblyGrowsInsteadOfJumping() {
    var assembly = assemblyUnits(oneLongPhrase(), 20);

    assertThat(assembly).hasSizeGreaterThan(1);
    // Every rung starts at bar 1 and reaches further than the last: this is chaining,
    // not another set of drills.
    assertThat(assembly).allSatisfy(unit -> assertThat(unit.startMeasure()).isZero());
    for (int i = 1; i < assembly.size(); i++) {
      assertThat(assembly.get(i).endMeasure())
          .isGreaterThan(assembly.get(i - 1).endMeasure());
    }

    // The first rung has to be reachable from a one-bar drill.
    assertThat(assembly.get(0).measureCount()).isLessThanOrEqualTo(4);
  }

  /** Playing the piece end to end is still the goal, and still the last thing asked. */
  @Test
  @DisplayName("the last rung is the whole piece")
  void assemblyEndsOnTheWholePiece() {
    var units = planner.plan(oneLongPhrase(), 20, SkillLevel.BEGINNER_0);
    var last = units.get(units.size() - 1);

    assertThat(last.kind()).isEqualTo(PracticeUnit.Kind.ASSEMBLY);
    assertThat(last.startMeasure()).isZero();
    assertThat(last.endMeasure()).isEqualTo(19);
  }

  /**
   * A long piece widens the step rather than adding rungs. Twenty-four assembly units on
   * a 96-bar score would be a second roadmap bolted onto the end of the first.
   */
  @Test
  @DisplayName("a long piece gets no more assembly rungs than a short one")
  void assemblyRungCountIsBounded() {
    var wholePiece = List.of(new ScoreDocumentChunk(
        "c0", 0, 0, 95, 96, 5.0, "PHRASE", "All", "CADENCE", List.of(), List.of()));

    assertThat(assemblyUnits(wholePiece, 96)).hasSizeLessThanOrEqualTo(5);
  }

  /** A piece already shorter than one section needs no chain — one run is the whole of it. */
  @Test
  @DisplayName("a very short piece is assembled in a single run")
  void shortPieceNeedsNoChain() {
    var threeBars = List.of(new ScoreDocumentChunk(
        "c0", 0, 0, 2, 3, 2.0, "PHRASE", "Short", "CADENCE", List.of(), List.of()));

    var assembly = assemblyUnits(threeBars, 3);

    assertThat(assembly).hasSize(1);
    assertThat(assembly.get(0).measureCount()).isEqualTo(3);
  }

  /**
   * A long piece is where this went wrong. Nothing about the plan may scale with the
   * length of the score except the number of units.
   */
  @Test
  @DisplayName("a 96-bar piece is still practised one bar at a time")
  void longPieceIsStillBarByBar() {
    var wholePiece = List.of(new ScoreDocumentChunk(
        "c0", 0, 0, 95, 96, 5.0, "PHRASE", "All", "CADENCE", List.of(), List.of()));

    var units = planner.plan(wholePiece, 96, SkillLevel.BEGINNER_0);

    assertThat(units).filteredOn(u -> u.kind() == PracticeUnit.Kind.DRILL).hasSize(96);
    assertThat(units)
        .filteredOn(u -> u.kind() != PracticeUnit.Kind.ASSEMBLY)
        .allSatisfy(unit -> assertThat(unit.measureCount()).isEqualTo(1));
  }

  @Test
  @DisplayName("BEGINNER_1 gets two bars at a time and no whole-piece framing")
  void beginnerOneGetsPairs() {
    var units = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_1);

    assertThat(units).allSatisfy(u -> assertThat(u.kind()).isEqualTo(PracticeUnit.Kind.DRILL));
    assertThat(units).hasSize(4);
    assertThat(units).allSatisfy(u -> assertThat(u.measureCount()).isEqualTo(2));
  }

  @Test
  @DisplayName("INTERMEDIATE and ADVANCED keep the worker's musical phrases intact")
  void experiencedPlayersKeepPhrases() {
    for (SkillLevel level : new SkillLevel[] {SkillLevel.INTERMEDIATE, SkillLevel.ADVANCED}) {
      var units = planner.plan(twoPhrases(), 8, level);

      assertThat(units).hasSize(2);
      assertThat(units).allSatisfy(u -> assertThat(u.measureCount()).isEqualTo(4));
      assertThat(units.get(0).startMeasure()).isZero();
      assertThat(units.get(1).startMeasure()).isEqualTo(4);
    }
  }

  /** One twenty-bar phrase — the shape the worker emits for a long, unbroken line. */
  private List<ScoreDocumentChunk> oneLongPhrase() {
    return List.of(new ScoreDocumentChunk(
        "c0", 0, 0, 19, 20, 4.0, "PHRASE", "Bars 1-20", "CADENCE", List.of(), List.of()));
  }

  /**
   * The bug this exists for. A twenty-bar phrase reached a beginner intact — 219 notes in
   * one exercise — because the phrase was the unit and nothing overrode it. The cap has to
   * win over the worker's musical boundary, not defer to it.
   */
  @Test
  @DisplayName("a long phrase is force-split for both beginner levels")
  void beginnersNeverReceiveALongPhrase() {
    for (SkillLevel level : new SkillLevel[] {SkillLevel.BEGINNER_0, SkillLevel.BEGINNER_1}) {
      var drills = planner.plan(oneLongPhrase(), 20, level).stream()
          .filter(u -> u.kind() == PracticeUnit.Kind.DRILL)
          .toList();

      assertThat(drills)
          .describedAs("drills for %s", level)
          .isNotEmpty()
          .allSatisfy(unit -> assertThat(unit.measureCount()).isLessThanOrEqualTo(2));
    }
  }

  @Test
  @DisplayName("INTERMEDIATE splits a phrase that runs past eight bars")
  void intermediateCapsLongPhrases() {
    var units = planner.plan(oneLongPhrase(), 20, SkillLevel.INTERMEDIATE);

    // 20 bars at a cap of 8: 8 + 8 + 4.
    assertThat(units).hasSize(3);
    assertThat(units).allSatisfy(u -> assertThat(u.measureCount()).isLessThanOrEqualTo(8));
    assertThat(units.get(0).measureCount()).isEqualTo(8);
    assertThat(units.get(2).measureCount()).isEqualTo(4);
  }

  /**
   * The cap is a beginner's aid, not a rule about music. Someone who sight-reads works in
   * phrases, and cutting a twenty-bar line into thirds for them removes the only structure
   * they were using.
   */
  @Test
  @DisplayName("ADVANCED keeps even a twenty-bar phrase whole")
  void advancedKeepsLongPhrasesWhole() {
    var units = planner.plan(oneLongPhrase(), 20, SkillLevel.ADVANCED);

    assertThat(units).hasSize(1);
    assertThat(units.get(0).measureCount()).isEqualTo(20);
  }

  @Test
  @DisplayName("a phrase that does not divide evenly still covers every bar exactly once")
  void unevenPhraseIsFullyCovered() {
    // Five bars at two-bar granularity: 2 + 2 + 1, with nothing lost or repeated.
    var chunks = List.of(new ScoreDocumentChunk(
        "c0", 0, 0, 4, 5, 3.0, "PHRASE", "Odd", "CADENCE", List.of(), List.of()));

    var units = planner.plan(chunks, 5, SkillLevel.BEGINNER_1);

    assertThat(units.stream().mapToInt(PracticeUnit::measureCount).sum()).isEqualTo(5);
    assertThat(units.get(0).startMeasure()).isZero();
    assertThat(units.get(units.size() - 1).endMeasure()).isEqualTo(4);
    for (int i = 1; i < units.size(); i++) {
      assertThat(units.get(i).startMeasure()).isEqualTo(units.get(i - 1).endMeasure() + 1);
    }
  }

  @Test
  @DisplayName("units are numbered consecutively from zero, framing included")
  void ordinalsAreConsecutive() {
    var units = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_0);

    for (int i = 0; i < units.size(); i++) {
      assertThat(units.get(i).ordinal()).isEqualTo(i);
    }
  }

  @Test
  @DisplayName("labels name bars the learner can find, not internal ordinals")
  void labelsUseBarNumbers() {
    var drills = planner.plan(twoPhrases(), 8, SkillLevel.BEGINNER_0).stream()
        .filter(u -> u.kind() == PracticeUnit.Kind.DRILL)
        .toList();

    // One-based, because bar 1 is what is printed on the page.
    assertThat(drills.get(0).label()).startsWith("Bar 1");
    assertThat(drills.get(4).label()).startsWith("Bar 5");
  }

  @Test
  @DisplayName("no chunks and no measures yields nothing rather than a bogus unit")
  void emptyDocumentYieldsNothing() {
    assertThat(planner.plan(List.of(), 0, SkillLevel.BEGINNER_0)).isEmpty();
  }
}
