import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * The metronome, and who owns it.
 *
 * These tests exist because the metronome was intermittent in a way no unit test could
 * have caught before: it ran on `setInterval` while the music ran on the audio clock,
 * a stop during the count-in orphaned a pending `setTimeout` that then started an
 * interval nobody held a handle to, and `startCountIn` scheduled a SECOND ongoing
 * click governed by unrelated legacy state. What is asserted here is therefore
 * ownership and scheduling, not sound.
 */
describe('PracticeAudioService metronome', () => {
  let audio: PracticeAudioService;
  let player: jasmine.SpyObj<PlayerAudioService>;
  let rewindToChunkStart: jasmine.Spy;
  let jumpToMeasure: jasmine.Spy;

  const practiceMode = signal<'FLOW' | 'WAIT' | 'RHYTHM'>('FLOW');
  const currentChunk = signal<{ startMeasure: number; endMeasure: number } | null>({
    startMeasure: 0,
    endMeasure: 1,
  });
  const countInBars = signal<0 | 1 | 2>(1);

  /** One quarter note at the top of the chunk — enough for the transport to have work. */
  const steps = [
    { start_sec: 0, start_tick: 0, duration_ticks: 480 },
    { start_sec: 0.5, start_tick: 480, duration_ticks: 480 },
  ];

  beforeEach(() => {
    rewindToChunkStart = jasmine.createSpy('rewindToChunkStart');
    jumpToMeasure = jasmine.createSpy('jumpToMeasure');
    player = jasmine.createSpyObj<PlayerAudioService>('PlayerAudioService', [
      'initSoundFont', 'isAudioBlocked', 'onAudioStateChange', 'schedule',
      'scheduleRepeat', 'scheduleDraw', 'scheduleEnd', 'startCountIn', 'start', 'stop',
      'rewind', 'clearSchedule', 'stopAllGuideNotes', 'playMetronomeClick', 'setGuideInstrument',
      'setGuideVolume', 'setMetronomeVolume', 'getCurrentTime', 'playGuideNote',
      'stopGuideNote', 'lookAheadSeconds',
    ]);
    player.initSoundFont.and.resolveTo(undefined as never);
    // The transport clock runs ahead of the sound; the service subtracts this.
    player.lookAheadSeconds.and.returnValue(0);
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
            loopEnabled: () => false,
            handMode: () => 'BOTH',
            currentStage: () => null,
            roadmap: () => ({ targetTempoBpm: 60 }),
            rewindToChunkStart,
          },
        },
        {
          provide: AlignmentCursorService,
          useValue: {
            jumpToMeasure,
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
              { index: 0, time_signature: { numerator: 4, denominator: 4 }, voices: [] },
            ],
          },
        },
      ],
    });

    practiceMode.set('FLOW');
    countInBars.set(1);
    audio = TestBed.inject(PracticeAudioService);
  });

  it('schedules the click on the transport, one per beat, after the count-in', async () => {
    await audio.startChunk(() => undefined);

    expect(player.scheduleRepeat).toHaveBeenCalledTimes(1);
    const [, interval, startAt] = player.scheduleRepeat.calls.mostRecent().args;
    // 60 bpm is one beat per second, starting where the count-in ends.
    expect(interval).toBe(1);
    expect(startAt).toBe(4);
  });

  it('tells the count-in not to schedule an ongoing click of its own', async () => {
    await audio.startChunk(() => undefined);

    const args = player.startCountIn.calls.mostRecent().args;
    expect(args[3]).toBeFalse();
  });

  it('schedules nothing in wait-for-me mode, which has no transport', async () => {
    practiceMode.set('WAIT');

    await audio.startChunk(() => undefined);

    expect(player.scheduleRepeat).not.toHaveBeenCalled();
    expect(player.start).not.toHaveBeenCalled();
  });

  /**
   * The orphan-timer regression. Stopping mid count-in used to leave a pending
   * `setTimeout` that started an interval after the stop; a second attempt then ran
   * two metronomes at once. Scheduling on the transport makes `clearSchedule` — which
   * cancels every transport event — the single teardown path.
   */
  it('leaves nothing running after a stop during the count-in', async () => {
    await audio.startChunk(() => undefined);
    player.clearSchedule.calls.reset();

    audio.stop();

    expect(player.clearSchedule).toHaveBeenCalled();

    // A second attempt must schedule exactly one metronome, not two.
    player.scheduleRepeat.calls.reset();
    await audio.startChunk(() => undefined);
    expect(player.scheduleRepeat).toHaveBeenCalledTimes(1);
  });

  /**
   * Rewinding is the session's job, because the wait gate has to move with the cursor.
   * Calling `cursor.jumpToMeasure` from here left the two on different steps, and on a
   * stage that opens with a rest for the practising hand nothing on screen was ever
   * highlighted again.
   */
  it('rewinds through the session rather than moving the cursor behind its back', async () => {
    await audio.startChunk(() => undefined);

    expect(rewindToChunkStart).toHaveBeenCalled();
    expect(jumpToMeasure).not.toHaveBeenCalled();
  });

  it('does not place the cursor at all in wait-for-me, where the session already has', async () => {
    practiceMode.set('WAIT');

    await audio.startChunk(() => undefined);

    expect(jumpToMeasure).not.toHaveBeenCalled();
    expect(rewindToChunkStart).not.toHaveBeenCalled();
  });

  /**
   * The Stop that was ignored. `startChunk` awaits the soundfont, and everything after
   * that await used to run regardless — so a stop during the download was undone by the
   * pending start, and the transport began with no Stop button left on screen.
   */
  it('abandons a start that was stopped while the soundfont was still loading', async () => {
    let landSoundfont!: () => void;
    player.initSoundFont.and.returnValue(
      new Promise<void>((resolve) => {
        landSoundfont = () => resolve();
      }) as never,
    );

    const starting = audio.startChunk(() => undefined);
    audio.stop();
    landSoundfont();
    await starting;

    expect(player.start).not.toHaveBeenCalled();
    expect(player.scheduleRepeat).not.toHaveBeenCalled();
    expect(rewindToChunkStart).not.toHaveBeenCalled();
  });
});
