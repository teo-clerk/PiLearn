import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { CountInStateService } from './count-in-state.service';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * The count-in lifecycle: how "Counting in…" comes down.
 *
 * These tests exist because the flag used to be cleared by a wall-clock timer armed
 * when `runCountIn` returned — seconds before the transport started, cancellable by a
 * loop re-entry that never reset the flag, and helpless against a throw between "flag
 * up" and "timer armed". Each of those left the transport button pinned on
 * "Counting in…" with taps sounding but never scoring. The transition is now a
 * transport event at the count-in's last beat; the wall clock survives only as a
 * watchdog for a transport that never starts.
 */
describe('PracticeAudioService count-in lifecycle', () => {
  let audio: PracticeAudioService;
  let player: jasmine.SpyObj<PlayerAudioService>;

  const practiceMode = signal<'FLOW' | 'WAIT' | 'RHYTHM'>('FLOW');
  const loopEnabled = signal(false);
  const currentChunk = signal<{ startMeasure: number; endMeasure: number } | null>({
    startMeasure: 0,
    endMeasure: 1,
  });
  const countInBars = signal<0 | 1 | 2>(1);
  let measureSignature: { numerator: number; denominator: number };

  const steps = [
    { start_sec: 0, start_tick: 0, duration_ticks: 480 },
    { start_sec: 0.5, start_tick: 480, duration_ticks: 480 },
  ];

  /** The transport event `runCountIn` schedules at the count-in's end. */
  const flipCall = () =>
    player.schedule.calls.all().find((call) => call.args[1] === 4) ?? null;

  /** Fire the flip: run the transport callback, then the draw it defers to. */
  const fireFlip = () => {
    const call = flipCall();
    if (!call) throw new Error('no flip scheduled at the count-in offset');
    player.scheduleDraw.calls.reset();
    call.args[0](4);
    player.scheduleDraw.calls.mostRecent().args[0]();
  };

  /** One macrotask, so a fire-and-forget `startChunk` inside the service can finish. */
  const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    measureSignature = { numerator: 4, denominator: 4 };
    player = jasmine.createSpyObj<PlayerAudioService>('PlayerAudioService', [
      'initSoundFont', 'isAudioBlocked', 'onAudioStateChange', 'schedule',
      'scheduleRepeat', 'scheduleDraw', 'scheduleEnd', 'startCountIn', 'start', 'stop',
      'rewind', 'clearSchedule', 'stopAllGuideNotes', 'playMetronomeClick', 'setGuideInstrument',
      'setGuideVolume', 'setMetronomeVolume', 'getCurrentTime', 'playGuideNote',
      'stopGuideNote', 'lookAheadSeconds',
    ]);
    player.initSoundFont.and.resolveTo(undefined as never);
    // Non-zero, so the flip (scheduled at exactly the count-in offset) is
    // distinguishable from cursor events (offset + lookahead and later).
    player.lookAheadSeconds.and.returnValue(0.1);
    player.isAudioBlocked.and.returnValue(false);
    player.onAudioStateChange.and.returnValue(() => undefined);
    player.start.and.resolveTo(undefined as never);
    player.getCurrentTime.and.returnValue(0);
    // 1 bar of 4/4 at 60 bpm = 4 seconds of count-in.
    player.startCountIn.and.returnValue(4);

    TestBed.configureTestingModule({
      providers: [
        { provide: PlayerAudioService, useValue: player },
        {
          provide: PracticeSessionService,
          useValue: {
            currentChunk: currentChunk.asReadonly(),
            practiceMode: practiceMode.asReadonly(),
            targetTempoBpm: () => 60,
            countInBars: countInBars.asReadonly(),
            metronomeEnabled: () => true,
            loopEnabled: () => loopEnabled(),
            handMode: () => 'BOTH',
            currentStage: () => null,
            roadmap: () => ({ targetTempoBpm: 60 }),
            rewindToChunkStart: () => undefined,
            completeLoopPass: () => undefined,
          },
        },
        {
          provide: AlignmentCursorService,
          useValue: {
            jumpToMeasure: () => undefined,
            syncToTick: () => undefined,
            stepIndexForMeasure: () => 0,
            stepsInRange: () => steps,
            reset: () => undefined,
          },
        },
        {
          provide: ScoreDocumentService,
          useValue: {
            document: () => ({ meta: { ppq: 480 } }),
            measures: () => [
              { index: 0, time_signature: measureSignature, voices: [] },
            ],
          },
        },
      ],
    });

    practiceMode.set('FLOW');
    loopEnabled.set(false);
    countInBars.set(1);
    audio = TestBed.inject(PracticeAudioService);
  });

  it('raises the flag for the count-in and lowers it from the transport at beat 1', async () => {
    await audio.startChunk(() => undefined);

    expect(audio.isCountingIn()).toBeTrue();
    expect(flipCall()).not.toBeNull();

    fireFlip();

    expect(audio.isCountingIn()).toBeFalse();
  });

  it('does not trust the wall clock — only the watchdog margin fires without a transport', async () => {
    jasmine.clock().install();
    try {
      await audio.startChunk(() => undefined);

      // The count-in itself has elapsed on the wall clock, but the transport (spied
      // away here, exactly like a context that never resumed) said nothing yet.
      jasmine.clock().tick(4000);
      expect(audio.isCountingIn()).toBeTrue();

      jasmine.clock().tick(1999);
      expect(audio.isCountingIn()).toBeTrue();

      // The watchdog: the learner gets a live button back instead of a pinned label.
      jasmine.clock().tick(1);
      expect(audio.isCountingIn()).toBeFalse();
    } finally {
      jasmine.clock().uninstall();
    }
  });

  /**
   * The loop-re-entry wedge. Loop restarts re-enter `startChunk` without a stop();
   * the old timer-based clear was cancelled at the top of every `runCountIn` without
   * resetting the flag, so a fast chunk-end pinned "Counting in…" forever.
   */
  it('recycles the flag cleanly when a loop pass restarts the chunk', async () => {
    loopEnabled.set(true);
    await audio.startChunk(() => undefined);
    fireFlip();
    expect(audio.isCountingIn()).toBeFalse();

    player.schedule.calls.reset();
    const [, endCallback] = player.scheduleEnd.calls.mostRecent().args;
    endCallback();
    await flushAsync();

    // The next pass is counting in again, with its own transport flip in place.
    expect(audio.isCountingIn()).toBeTrue();
    expect(flipCall()).not.toBeNull();
    fireFlip();
    expect(audio.isCountingIn()).toBeFalse();
  });

  it('never strands the flag when the count-in itself throws', async () => {
    player.startCountIn.and.throwError('no context');

    await expectAsync(audio.startChunk(() => undefined)).toBeRejected();

    expect(audio.isCountingIn()).toBeFalse();
    expect(player.start).not.toHaveBeenCalled();
  });

  it('treats a NaN count-in offset as no count-in instead of poisoning the schedule', async () => {
    player.startCountIn.and.returnValue(NaN);

    await audio.startChunk(() => undefined);

    expect(audio.isCountingIn()).toBeFalse();
    const [, interval, startAt] = player.scheduleRepeat.calls.mostRecent().args;
    expect(Number.isFinite(interval)).toBeTrue();
    expect(Number.isFinite(startAt)).toBeTrue();
    const [endAt] = player.scheduleEnd.calls.mostRecent().args;
    expect(Number.isFinite(endAt)).toBeTrue();
  });

  it('falls back to 4/4 when the measure carries a degenerate time signature', async () => {
    measureSignature = { numerator: 0, denominator: 4 };

    await audio.startChunk(() => undefined);

    const [, timeSigEvent] = player.startCountIn.calls.mostRecent().args;
    expect((timeSigEvent as { timeSignature: number[] }).timeSignature).toEqual([4, 4]);
  });

  it('lowers the flag on a stop during the count-in', async () => {
    await audio.startChunk(() => undefined);
    expect(audio.isCountingIn()).toBeTrue();

    audio.stop();

    expect(audio.isCountingIn()).toBeFalse();
  });

  it('shares one flag with the session-facing state service', async () => {
    const state = TestBed.inject(CountInStateService);

    await audio.startChunk(() => undefined);
    expect(state.countingIn()).toBeTrue();

    fireFlip();
    expect(state.countingIn()).toBeFalse();
  });
});
