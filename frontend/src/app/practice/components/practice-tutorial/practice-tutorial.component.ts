import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { StagePhase } from '../../services/practice-session.service';

/** One row of the QWERTY cheat sheet. */
interface KeyRow {
  keys: string;
  meaning: string;
}

interface Slide {
  title: string;
  lede: string;
  points: readonly string[];
  keys?: readonly KeyRow[];
}

/**
 * What each phase is for, in the learner's words.
 *
 * Moved here from the old always-visible `stage-guide` banner. The wording is
 * deliberately specific about the *mechanism* ("the app plays the other hand") rather
 * than encouraging: a learner who understands why a stage exists will finish it; one
 * who is only told it is important will skip it.
 *
 * It is on demand rather than permanent because it is reference material. It answered a
 * question the learner asks once, then occupied a sixth of the screen for the rest of
 * the session.
 */
const PHASE_EXPLAINERS: Readonly<Record<StagePhase, { title: string; body: string; goal: string }>> = {
  RHYTHM_TAP: {
    title: 'Tap the rhythm',
    body:
      'Any key at all — this stage is about when, not what. Tap along with the click ' +
      'so the shape of these bars is in your hands before you have to find the notes ' +
      'as well.',
    goal: 'One run in time. Wrong notes are not a thing here.',
  },
  HANDS_SEPARATE: {
    title: 'Hands separate',
    // Whether the app plays the other hand depends on the stage, not the phase — a
    // "no rush" stage is silent, an "accompaniment" stage is not. The stage's own goal
    // line says which; this stays true for both.
    body:
      'Focus on one hand at a time. Get the fingering and shape secure at a relaxed ' +
      'tempo — speed comes later, and comes easily once this is solid.',
    goal: 'Two clean runs with this hand alone.',
  },
  CHUNK_DRILL: {
    title: 'Chunk drill',
    body:
      'Both hands now, on just these few bars. The app waits for you, so take the time ' +
      'to find each note rather than pushing through mistakes.',
    goal: 'Two accurate runs with both hands.',
  },
  TEMPO_RAMP: {
    title: 'Tempo ramp',
    body:
      'This is where it becomes muscle memory. The tempo steps up each time you play a ' +
      'clean run, and steps back down if a rung is too fast — that is the system working, ' +
      'not you failing.',
    goal: 'Hold accuracy and timing as the tempo climbs.',
  },
  FULL_FLUENCY: {
    title: 'Full fluency',
    body:
      'Play it through at the target tempo, without the guide track. Small errors are ' +
      'fine here — keeping the pulse going matters more than perfection.',
    goal: 'One clean run at full tempo.',
  },
};

const QWERTY_ROWS: readonly KeyRow[] = [
  { keys: 'A S D F G H J K L', meaning: 'White keys — C D E F G A B C D' },
  { keys: 'W E · T Y U · O P', meaning: 'Black keys — C♯ D♯ · F♯ G♯ A♯ · C♯ D♯' },
  { keys: 'Z / X', meaning: 'Move down or up an octave' },
];

const SHORTCUT_ROWS: readonly KeyRow[] = [
  { keys: 'Space', meaning: 'Play or stop' },
  { keys: 'R', meaning: 'Restart this exercise' },
  { keys: 'Shift + L', meaning: 'Loop on or off' },
  { keys: 'Shift + G', meaning: 'Guide track on or off' },
  { keys: 'Esc', meaning: 'Close this panel' },
];

const SLIDES: readonly Slide[] = [
  {
    title: 'The idea',
    lede: 'A piece is broken into short exercises, and each exercise into steps.',
    points: [
      'An exercise is a couple of bars — short enough that you can get it right.',
      'Within it, steps take you from one hand slowly to both hands at tempo.',
      'Clear a step by playing it accurately; the app moves you on.',
      'Use ‹ Prev and Next › in the bar above to move between exercises freely.',
    ],
  },
  {
    title: 'Playing the notes',
    lede: 'Three ways in. Use whichever you have — they all score the same.',
    points: [
      'MIDI keyboard: plug it in and PiLearn switches to it automatically.',
      'Computer keyboard: pick "Keyboard" in the bar, then use the rows below.',
      'Mouse or touch: click the on-screen piano. Drag across it to glissando.',
    ],
    keys: QWERTY_ROWS,
  },
  {
    title: 'Reading the feedback',
    lede: 'The on-screen piano answers every key press immediately.',
    points: [
      'Violet keys — where your hand starts. Shown until the run begins.',
      'Blue key — this is the note the app is waiting for.',
      'Green flash — correct. You will also see a green tick float up.',
      'Red flash — wrong note. A badge names the note it expected.',
      'Accuracy and timing sit in the bar above and update as you play.',
    ],
  },
  {
    title: 'Shortcuts',
    lede: 'Everything in the bar has a key, so you can keep your hands on the keys.',
    points: [
      'Letters double as piano keys when the computer keyboard is your instrument, ' +
        'which is why loop and guide need Shift.',
    ],
    keys: SHORTCUT_ROWS,
  },
];

/**
 * On-demand explanation of the practice surface.
 *
 * Opened from the "How to play" button, closed with Escape or the backdrop. Nothing
 * here is shown unless the learner asks for it — that is the difference between this
 * and the three stacked explainer banners it replaces.
 */
@Component({
  selector: 'app-practice-tutorial',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './practice-tutorial.component.html',
  styleUrl: './practice-tutorial.component.css',
})
export class PracticeTutorialComponent {
  /** The phase the learner is on, so the panel opens on what they are doing now. */
  readonly phase = input.required<StagePhase>();
  /** What this particular stage asks, from the ladder that built it. */
  readonly stageGoal = input<string>('');
  /** What clears the stage as of now — the same line the strip shows, so they agree. */
  readonly criterionLine = input<string>('');

  readonly close = output<void>();

  readonly slides = SLIDES;
  readonly index = signal(0);

  readonly current = computed(() => SLIDES[this.index()]);
  readonly isFirst = computed(() => this.index() === 0);
  readonly isLast = computed(() => this.index() === SLIDES.length - 1);

  readonly explainer = computed(() => PHASE_EXPLAINERS[this.phase()]);

  /** The stage's own instruction first, then why this phase exists. */
  readonly body = computed(() => {
    const goal = this.stageGoal();
    const body = this.explainer().body;
    return goal ? `${goal} ${body}` : body;
  });

  /** The live criterion when the host supplies it; the phase's generic goal otherwise. */
  readonly criterionText = computed(() => this.criterionLine() || this.explainer().goal);

  next(): void {
    if (!this.isLast()) this.index.update((i) => i + 1);
  }

  previous(): void {
    if (!this.isFirst()) this.index.update((i) => i - 1);
  }

  goTo(index: number): void {
    if (index >= 0 && index < SLIDES.length) this.index.set(index);
  }
}
