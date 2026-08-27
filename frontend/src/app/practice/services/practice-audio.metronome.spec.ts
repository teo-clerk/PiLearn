import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * How loud the metronome is, and who decides.
 *
 * The click had no level control at all: it was a soundfont percussion sample at a
 * fixed velocity, which on GeneralUserGS is quiet enough that learners reported the
 * metronome as not working. Volume is now an explicit level on a gain node, exposed so
 * the practice bar can offer a slider — and the click no longer depends on a soundfont
 * having finished downloading to make a sound at all.
 */
describe('PracticeAudioService metronome volume', () => {
  let audio: PracticeAudioService;
  let player: jasmine.SpyObj<PlayerAudioService>;

  const practiceMode = signal<'FLOW' | 'WAIT' | 'RHYTHM'>('FLOW');
  const currentChunk = signal<{ startMeasure: number; endMeasure: number } | null>({
    startMeasure: 0,
    endMeasure: 1,
  });

  const steps = [
    { start_sec: 0, start_tick: 0, duration_ticks: 480 },
    { start_sec: 0.5, start_tick: 480, duration_ticks: 480 },
  ];

  beforeEach(() => {
    player = jasmine.createSpyObj<PlayerAudioService>('PlayerAudioService', [
      'initSoundFont', 'isAudioBlocked', 'onAudioStateChange', 'schedule',
      'scheduleRepeat', 'scheduleDraw', 'scheduleEnd', 'startCountIn', 'start', 'stop',
      'rewind', 'clearSchedule', 'stopAllGuideNotes', 'playMetronomeClick', 'playMetronomeClickAt',
      'setGuideInstrument', 'setGuideVolume', 'setMetronomeVolume', 'getCurrentTime',
      'playGuideNote', 'stopGuideNote', 'lookAheadSeconds',
    ]);
    player.initSoundFont.and.resolveTo(undefined as never);
    // The transport clock runs ahead of the sound; the service subtracts this.
    player.lookAheadSeconds.and.returnValue(0);
    player.isAudioBlocked.and.returnValue(false);
    player.onAudioStateChange.and.returnValue(() => undefined);
    player.start.and.resolveTo(undefined as never);
    player.getCurrentTime.and.returnValue(0);
    player.startCountIn.and.returnValue(0);

    TestBed.configureTestingModule({
      providers: [
        { provide: PlayerAudioService, useValue: player },
        {
          provide: PracticeSessionService,
          useValue: {
            currentChunk: currentChunk.asReadonly(),
            practiceMode: practiceMode.asReadonly(),
            targetTempoBpm: () => 60,
            countInBars: signal(0 as const).asReadonly(),
            metronomeEnabled: () => true,
            loopEnabled: () => false,
            handMode: () => 'BOTH',
            currentStage: () => null,
            roadmap: () => ({ targetTempoBpm: 60 }),
            rewindToChunkStart: () => undefined,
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
              { index: 0, time_signature: { numerator: 4, denominator: 4 }, voices: [] },
            ],
          },
        },
      ],
    });

    practiceMode.set('FLOW');
    audio = TestBed.inject(PracticeAudioService);
  });

  it('starts at 0.8, loud enough to be heard over the piano', () => {
    expect(audio.metronomeVolume()).toBe(0.8);
  });

  it('carries a change down to the output stage that actually sets the level', () => {
    audio.setMetronomeVolume(0.25);

    expect(audio.metronomeVolume()).toBe(0.25);
    expect(player.setMetronomeVolume).toHaveBeenCalledWith(0.25);
  });

  /**
   * A range input can be dragged to its end and a caller can compute a value from a
   * percentage; neither should be able to hand the gain node a number outside unity.
   */
  it('clamps a value from outside the slider range', () => {
    audio.setMetronomeVolume(4);
    expect(audio.metronomeVolume()).toBe(1);

    audio.setMetronomeVolume(-1);
    expect(audio.metronomeVolume()).toBe(0);
  });

  /**
   * Silence has to stay reachable. Guarding the forward with a truthiness check — the
   * obvious way to write it — would make the slider work everywhere except the one
   * position a learner drags to when they want the click off.
   */
  it('lets the slider reach zero', () => {
    audio.setMetronomeVolume(0);

    expect(player.setMetronomeVolume).toHaveBeenCalledWith(0);
  });

  /** The level is applied when a run starts, not only when the slider moves. */
  it('applies the current level to the run it is starting', async () => {
    audio.setMetronomeVolume(0.4);
    player.setMetronomeVolume.calls.reset();

    await audio.startChunk(() => undefined);

    expect(player.setMetronomeVolume).toHaveBeenCalledWith(0.4);
  });
});
