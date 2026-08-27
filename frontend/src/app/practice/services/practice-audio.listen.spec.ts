import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Listening to the exercise, and the clock everything is measured against.
 *
 * Two things live here because they share a fixture — a fully spied `PlayerAudioService`,
 * which is the only way to assert on scheduling without a real AudioContext.
 *
 * The lookahead half is the one that was silently wrong. Tone's transport clock reads
 * `context.currentTime + lookAhead`, so `Transport.seconds` is a tenth of a second AHEAD
 * of the sound leaving the speakers, while the metronome click — scheduled at its exact
 * audio time — is not. Every press was therefore stamped ~100 ms late, and the cursor,
 * driven from a transport callback that fires a lookahead early, had usually already
 * moved to the next step by the time the current one was audible. A note played on the
 * beat was compared against the NEXT note's onset and came back EARLY.
 */
describe('PracticeAudioService listening and clock', () => {
  let audio: PracticeAudioService;
  let player: jasmine.SpyObj<PlayerAudioService>;

  const practiceMode = signal<'FLOW' | 'WAIT' | 'RHYTHM'>('WAIT');
  const handMode = signal<'BOTH' | 'LEFT' | 'RIGHT'>('BOTH');
  const currentChunk = signal<{ startMeasure: number; endMeasure: number } | null>({
    startMeasure: 0,
    endMeasure: 1,
  });

  const LOOK_AHEAD = 0.1;

  const steps = [
    { start_sec: 0, start_tick: 0, duration_ticks: 480, hands: ['RIGHT'], pitches: [72] },
    { start_sec: 0.5, start_tick: 480, duration_ticks: 480, hands: ['LEFT'], pitches: [48] },
  ];

  /** Two bars, one note per hand per bar. */
  const measures = [
    {
      index: 0,
      time_signature: { numerator: 4, denominator: 4 },
      voices: [{
        notes: [
          { midi: 72, hand: 'RIGHT', start_sec: 0, duration_sec: 0.5, is_grace: false },
          { midi: 48, hand: 'LEFT', start_sec: 0, duration_sec: 0.5, is_grace: false },
        ],
      }],
    },
    {
      index: 1,
      time_signature: { numerator: 4, denominator: 4 },
      voices: [{
        notes: [
          { midi: 74, hand: 'RIGHT', start_sec: 0.5, duration_sec: 0.5, is_grace: false },
        ],
      }],
    },
  ];

  beforeEach(() => {
    practiceMode.set('WAIT');
    handMode.set('BOTH');

    player = jasmine.createSpyObj<PlayerAudioService>('PlayerAudioService', [
      'initSoundFont', 'isAudioBlocked', 'onAudioStateChange', 'schedule',
      'scheduleRepeat', 'scheduleDraw', 'scheduleEnd', 'startCountIn', 'start', 'stop',
      'rewind', 'clearSchedule', 'stopAllGuideNotes', 'setGuideInstrument',
      'setGuideVolume', 'setMetronomeVolume', 'getCurrentTime', 'playGuideNote',
      'stopGuideNote', 'lookAheadSeconds',
    ]);
    player.initSoundFont.and.resolveTo(undefined as never);
    player.isAudioBlocked.and.returnValue(false);
    player.onAudioStateChange.and.returnValue(() => undefined);
    player.start.and.resolveTo(undefined as never);
    player.startCountIn.and.returnValue(0);
    player.lookAheadSeconds.and.returnValue(LOOK_AHEAD);

    TestBed.configureTestingModule({
      providers: [
        { provide: PlayerAudioService, useValue: player },
        {
          provide: PracticeSessionService,
          useValue: {
            currentChunk: currentChunk.asReadonly(),
            currentStage: () => ({ stage: { guideOpposingHand: false } }),
            practiceMode: () => practiceMode(),
            handMode: () => handMode(),
            targetTempoBpm: () => 60,
            roadmap: () => ({ targetTempoBpm: 60 }),
            countInBars: () => 0,
            metronomeEnabled: () => true,
            loopEnabled: () => false,
            rewindToChunkStart: () => undefined,
          },
        },
        {
          provide: AlignmentCursorService,
          useValue: {
            stepIndexForMeasure: () => 0,
            stepsInRange: () => steps,
            currentStep: () => steps[0],
            stepAheadForHand: (hand: string) =>
              steps.find((step) => step.hands.includes(hand)) ?? null,
            syncToTick: () => undefined,
            reset: () => undefined,
          },
        },
        {
          provide: ScoreDocumentService,
          useValue: {
            document: () => ({ meta: { ppq: 480 } }),
            measures: () => measures,
          },
        },
      ],
    });

    audio = TestBed.inject(PracticeAudioService);
  });

  // ── The clock ──────────────────────────────────────────────────────────────

  it('reports the time the learner is hearing, not the time the transport has reached', () => {
    player.getCurrentTime.and.returnValue(2);

    // 2 s on the transport clock is 1.9 s of sound already out of the speakers.
    expect(audio.currentSeconds()).toBeCloseTo(2 - LOOK_AHEAD, 6);
  });

  it('never reports a negative time during the first lookahead', () => {
    player.getCurrentTime.and.returnValue(0.02);
    expect(audio.currentSeconds()).toBe(0);
  });

  it('moves the cursor when the note sounds, not a lookahead before it', async () => {
    practiceMode.set('FLOW');
    await audio.startChunk(() => undefined);

    const cursorMoves = player.schedule.calls.allArgs().map(([, at]) => at as number);

    // The two steps sit at 0 s and 0.5 s of the chunk; each is scheduled a lookahead
    // later so that the callback — which fires early by exactly that much — lands on
    // the sound rather than ahead of it.
    expect(cursorMoves).toContain(LOOK_AHEAD);
    expect(cursorMoves).toContain(0.5 + LOOK_AHEAD);
  });

  // ── Listening ──────────────────────────────────────────────────────────────

  it('plays both hands, whatever the stage asks the learner for', async () => {
    handMode.set('RIGHT');
    await audio.startListening(() => undefined);

    const guided = player.schedule.calls
      .allArgs()
      .map(([callback]) => callback)
      .filter((callback) => {
        player.playGuideNote.calls.reset();
        (callback as (time: number) => void)(0);
        return player.playGuideNote.calls.any();
      })
      .length;

    // Three notes in the chunk: right, left, right. A hands-separate stage would
    // normally guide only the opposing hand — one of them.
    expect(guided).toBe(3);
  });

  it('runs a transport even in Wait-for-Me, which otherwise has none', async () => {
    practiceMode.set('WAIT');
    await audio.startListening(() => undefined);

    expect(player.start).toHaveBeenCalled();
    expect(audio.isListening()).toBeTrue();
  });

  it('stops listening when the transport is stopped', async () => {
    await audio.startListening(() => undefined);
    audio.stop();

    expect(audio.isListening()).toBeFalse();
  });

  /**
   * A demonstration is not an attempt, so nothing may be scored against it. The clock
   * has to say "no onset" or the input services would stamp deviations onto presses the
   * learner made while listening.
   */
  it('offers no onset to score against while listening', async () => {
    await audio.startListening(() => undefined);

    expect(audio.expectedOnsetSeconds()).toBeNull();
  });

  // ── Hand-aware onsets ──────────────────────────────────────────────────────

  it('times a one-hand stage against the next note for that hand', async () => {
    practiceMode.set('FLOW');
    handMode.set('LEFT');
    await audio.startChunk(() => undefined);

    // The cursor is on step 0, which is right hand only. A left-hand learner is due at
    // step 1, and measuring them against step 0 would call every note of theirs late.
    expect(audio.expectedOnsetSeconds()).toBeCloseTo(0.5, 6);
  });
});
