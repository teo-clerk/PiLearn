package org.pianoml.backend.learning;

/**
 * One practice objective over a chunk.
 *
 * @param handMode RIGHT | LEFT | BOTH
 * @param mode see {@link StageMode}
 * @param showNoteNames draw pitch names on the keyboard and cursor for this stage
 * @param guideOpposingHand play the other hand back while the learner plays theirs
 * @param label what the stage is called, e.g. "Right hand with accompaniment"
 * @param goal one sentence on what to do and what the app does meanwhile, e.g. "Play
 *     the right hand in time; the app plays the left." Emitted here rather than inferred
 *     from the other fields because only the builder knows why the stage exists.
 */
public record RoadmapStage(
    int ordinal,
    String handMode,
    int tempoBpm,
    String mode,
    boolean useMetronome,
    boolean showNoteNames,
    boolean guideOpposingHand,
    String label,
    String goal,
    MasteryCriterion criterion,
    int estimatedMinutes) {}
