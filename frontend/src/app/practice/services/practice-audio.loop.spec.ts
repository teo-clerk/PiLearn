import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Where the transport is when a chunk is scheduled onto it.
 *
 * Every event the practice surface schedules is placed relative to transport zero, and
 * `transport.cancel()` — which is all a teardown used to do — empties the timeline but
 * leaves the clock running. A loop pass re-enters `startChunk` without a stop, so from
 * its second pass every attempt was scheduled at times the transport had already passed:
 * the cursor froze on the first step, the end callback never fired, and every key press
 * was measured against one fixed onset while the clock climbed. Only the repeating
 * metronome kept going, which made the surface look alive.
 *
 * Asserted here as call order on a spied `PlayerAudioService`, because the defect is
 * precisely that the transport was never told to rewind — not anything audible.
 */
describe('PracticeAudioService looping and restarts', () => {
  let audio: PracticeAudioService;
  let player: jasmine.SpyObj<PlayerAudioService>;
  let order: string[];
  let endCallback: (() => void) | null;

  const loopEnabled = signal(false);
  const practiceMode = signal<'FLOW' | 'WAIT' | 'RHYTHM'>('FLOW');
  const currentChunk = signal<{ startMeasure: number; endMeasure: number } | null>({
    startMeasure: 0,
    endMeasure: 1,
  });

  const steps = [
    { start_sec: 0, start_tick: 0, duration_ticks: 480, hands: ['RIGHT'], pitches: [72] },
    { start_sec: 0.5, start_tick: 480, duration_ticks: 480, hands: ['RIGHT'], pitches: [74] },
  ];

  /** Let every pending microtask and the timers the service sets run. */
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

  /** A `start()` the test resolves by hand, to stand in for a slow audio context. */
  function deferredStart(): () => void {
    let release: () => void = () => undefined;
    player.start.and.returnValue(
      new Promise<void>((resolve) => {
        release = () => {
          order.push('start');
          resolve();
        };
      }),
    );
    return () => release();
  }

  beforeEach(() => {
    order = [];
    endCallback = null;
    loopEnabled.set(false);
    practiceMode.set('FLOW');

    player = jasmine.createSpyObj<PlayerAudioService>('PlayerAudioService', [
      'initSoundFont', 'isAudioBlocked', 'onAudioStateChange', 'schedule',
      'scheduleRepeat', 'scheduleDraw', 'scheduleEnd', 'startCountIn', 'start', 'stop',
      'rewind', 'clearSchedule', 'stopAllGuideNotes', 'playMetronomeClickAt',
      'setGuideInstrument', 'setGuideVolume', 'setMetronomeVolume', 'getCurrentTime',
      'playGuideNote', 'stopGuideNote', 'lookAheadSeconds',
    ]);
    player.initSoundFont.and.resolveTo(undefined as never);
    player.lookAheadSeconds.and.returnValue(0);
    player.isAudioBlocked.and.returnValue(false);
    player.onAudioStateChange.and.returnValue(() => undefined);
    player.getCurrentTime.and.returnValue(0);
    player.startCountIn.and.returnValue(0);

    player.rewind.and.callFake(() => { order.push('rewind'); });
    player.stop.and.callFake(() => { order.push('stop'); });
    player.schedule.and.callFake(() => { order.push('schedule'); });
    player.start.and.callFake(async () => { order.push('start'); });
    player.scheduleEnd.and.callFake((_at: number, callback: () => void) => {
      endCallback = callback;
      order.push('end');
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: PlayerAudioService, useValue: player },
        {
          provide: PracticeSessionService,
          useValue: {
            currentChunk: currentChunk.asReadonly(),
            practiceMode: practiceMode.asReadonly(),
            targetTempoBpm: () => 60,
            countInBars: () => 0,
            metronomeEnabled: () => true,
            loopEnabled: loopEnabled.asReadonly(),
            handMode: () => 'BOTH',
            currentStage: () => null,
            roadmap: () => ({ targetTempoBpm: 60 }),
            rewindToChunkStart: () => undefined,
            completeLoopPass: () => { order.push('pass'); },
          },
        },
        {
          provide: AlignmentCursorService,
          useValue: {
            jumpToMeasure: () => undefined,
            syncToTick: () => undefined,
            stepIndexForMeasure: () => 0,
            stepsInRange: () => steps,
            currentStep: () => steps[0],
            stepAheadForHand: () => steps[0],
            reset: () => undefined,
          },
        },
        {
          provide: ScoreDocumentService,
          useValue: {
            document: () => ({ meta: { ppq: 480 } }),
            measures: () => [
              { index: 0, time_signature: { numerator: 4, denominator: 4 }, voices: [] },
            ],
          },
        },
      ],
    });

    audio = TestBed.inject(PracticeAudioService);
  });

  it('rewinds the transport before anything is scheduled on it', async () => {
    await audio.startChunk(() => undefined);

    expect(order.indexOf('rewind')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('rewind')).toBeLessThan(order.indexOf('schedule'));
    expect(order.indexOf('rewind')).toBeLessThan(order.indexOf('start'));
  });

  it('starts every loop pass from transport zero', async () => {
    loopEnabled.set(true);
    const onEnd = jasmine.createSpy('onEnd');
    await audio.startChunk(onEnd);
    expect(endCallback).not.toBeNull();

    endCallback?.();
    await flush();

    const starts = order.reduce<number[]>(
      (found, entry, index) => (entry === 'start' ? [...found, index] : found), []);
    expect(starts.length).toBe(2);
    expect(order.slice(starts[0], starts[1])).toContain('rewind');
    // Looping is a drill, not a run: the summary does not fire between passes — but
    // the pass that ended is owed in full, so the summary at Stop can divide by it.
    expect(order.slice(starts[0], starts[1])).toContain('pass');
    expect(onEnd).not.toHaveBeenCalled();
  });

  /**
   * A loop pass is not a stop. `PlayerAudioService.stop()` also silences every learner
   * note, and a note held across the loop boundary would be cut off mid-sound.
   */
  it('does not silence the learner between passes', async () => {
    loopEnabled.set(true);
    await audio.startChunk(() => undefined);

    endCallback?.();
    await flush();

    expect(player.stop).not.toHaveBeenCalled();
  });

  it('stops and reports the end when loop is off', async () => {
    const onEnd = jasmine.createSpy('onEnd');
    await audio.startChunk(onEnd);

    endCallback?.();
    await flush();

    expect(player.stop).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(player.start).toHaveBeenCalledTimes(1);
    // A run that ends is scored by its caller, not counted as a pass behind another.
    expect(order).not.toContain('pass');
  });

  /**
   * Play pressed while a demonstration is still waiting on the audio context.
   *
   * Both share the one in-flight `start()`. When it resolves, the superseded Listen
   * continuation used to run a full stop — bumping the token, emptying the timeline and
   * resetting the cursor of the attempt that had just been laid out on top of it.
   */
  it('lets a Play that overtakes an in-flight Listen keep its transport', async () => {
    const release = deferredStart();

    void audio.startListening(() => undefined);
    await flush();
    expect(audio.isListening()).toBeTrue();

    audio.stop();
    const run = audio.startChunk(() => undefined);
    await flush();

    release();
    await run;
    await flush();

    expect(player.stop).toHaveBeenCalledTimes(1);
    expect(audio.isListening()).toBeFalse();
    // The attempt's schedule is intact: the onset a key press is measured against exists.
    expect(audio.expectedOnsetSeconds()).not.toBeNull();
  });

  /**
   * The opposite case: a Stop that landed while the context was resuming, with nothing
   * scheduled since. The committed `transport.start()` is the only thing running, and it
   * has to be undone or the transport free-runs under the next attempt.
   */
  it('undoes a start that a Stop could no longer reach', async () => {
    const release = deferredStart();

    const run = audio.startChunk(() => undefined);
    await flush();
    audio.stop();

    release();
    await run;

    expect(order.lastIndexOf('rewind')).toBeGreaterThan(order.lastIndexOf('stop'));
    expect(audio.expectedOnsetSeconds()).toBeNull();
  });
});
