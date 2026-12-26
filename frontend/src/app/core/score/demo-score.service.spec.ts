import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { DemoScoreService } from './demo-score.service';
import type { ScoreDocument } from './score-document.model';

function fakeDoc(hands: ('RIGHT' | 'LEFT')[], grade = 0.5, tempo = 60): ScoreDocument {
  return {
    schema_version: '1.0',
    score_id: 'test-piece',
    revision: 1,
    analysis_version: 'test',
    playback_order: [0, 1, 2, 3],
    harmony: [],
    meta: {
      title: 'Test Piece',
      composer: 'PiLearn Exercise',
      arranger: null,
      key: { fifths: 0, mode: 'major' },
      time_signatures: [[0, { numerator: 4, denominator: 4 }]],
      tempo_map: [[0, tempo]],
      target_tempo_bpm: tempo,
      measure_count: 4,
      duration_sec: 16,
      divisions: 480,
      ppq: 480,
      has_pickup: false,
      has_lyrics: false,
    },
    source: {
      kind: 'MUSICXML',
      input_hash: 'abc',
      page_count: null,
      omr_engine: 'none',
      omr_engine_version: null,
      pipeline_version: 'test',
    },
    parts: [],
    segments: [],
    chunks: [
      {
        id: 'chunk000',
        ordinal: 0,
        start_measure: 0,
        end_measure: 3,
        measure_count: 4,
        difficulty: grade,
        kind: 'PRIMARY',
        label: 'Bars 1-4',
        boundary_reason: 'END',
        segment_ids: ['seg000'],
        patterns: [],
      },
    ],
    alignment: {
      ppq: 480,
      steps: [
        {
          index: 0,
          measure_index: 0,
          osmd_cursor_index: 0,
          start_tick: 0,
          duration_ticks: 480,
          start_sec: 0,
          note_ids: ['n1'],
          pitches: [60],
          hands,
          is_repeat_jump: false,
          jump_target_index: null,
          alignment_confidence: 1,
        },
      ],
      by_tick: { '0': 0 },
      by_measure: { '0': 0 },
      mean_confidence: 1,
    },
    difficulty: {
      global_grade: grade,
      mean_measure_difficulty: grade,
      p90_measure_difficulty: grade,
      hardest_measures: [0],
      weights_version: 'test',
    },
    confidence: {
      document_confidence: 1,
      status: 'OK',
      pages: [],
      issues: [],
    },
  };
}

describe('DemoScoreService', () => {
  let service: DemoScoreService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    service = TestBed.inject(DemoScoreService);
  });

  it('recognises every starter, graduation and sandbox slug as local', () => {
    expect(DemoScoreService.isDemo('find-middle-c')).toBeTrue();
    expect(DemoScoreService.isDemo('ode-to-joy')).toBeTrue();
    expect(DemoScoreService.isDemo('bach-prelude-c')).toBeTrue();
    expect(DemoScoreService.isDemo('demo')).toBeTrue();
    expect(DemoScoreService.isDemo('user-uploaded-uuid')).toBeFalse();
  });

  it('keeps right-hand-only starter pieces strictly on the right hand with note names', () => {
    const roadmap = service.buildRoadmap(fakeDoc(['RIGHT'], 0.5, 60), 'find-middle-c');
    const stages = roadmap.chunks[0].stages;

    expect(stages.every((s) => s.handMode === 'RIGHT')).toBeTrue();
    expect(stages[0].mode).toBe('WAIT');
    expect(stages[0].showNoteNames).toBeTrue();
    expect(stages[stages.length - 1].mode).toBe('FLOW');
    expect(stages[stages.length - 1].tempoBpm).toBe(60);
  });

  it('builds a hands-separate to hands-together progression for two-hand pieces', () => {
    const roadmap = service.buildRoadmap(fakeDoc(['LEFT', 'RIGHT'], 2.2, 84), 'lightly-row');
    const stages = roadmap.chunks[0].stages;

    expect(stages[0].handMode).toBe('RIGHT');
    expect(stages[0].mode).toBe('WAIT');
    expect(stages[1].handMode).toBe('LEFT');
    expect(stages[1].mode).toBe('WAIT');
    expect(stages[2].handMode).toBe('BOTH');
    expect(stages[2].mode).toBe('WAIT');
    expect(stages[3].handMode).toBe('BOTH');
    expect(stages[3].mode).toBe('FLOW');
    expect(stages[stages.length - 1].handMode).toBe('BOTH');
    expect(stages[stages.length - 1].tempoBpm).toBe(85);
  });
});
