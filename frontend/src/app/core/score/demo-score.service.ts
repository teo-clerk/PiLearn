import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { type Observable, forkJoin, map, shareReplay } from 'rxjs';
import type { PracticeBundle } from './score-document.service';
import type {
  Hand,
  Roadmap,
  RoadmapChunk,
  RoadmapStage,
  ScoreDocument,
} from './score-document.model';

/** Default sandbox piece when the route is `/practice/demo`. */
export const DEMO_SCORE_ID = 'demo';

/** First piece on the zero-to-songs solo starter path. */
export const FIRST_STARTER_SLUG = 'find-middle-c';

/** Every id served from local assets rather than the backend API. */
export const DEMO_SLUGS = [
  'find-middle-c',
  'hot-cross-buns',
  'mary-had-a-little-lamb',
  'au-clair-de-la-lune',
  'lightly-row',
  'ode-to-joy',
  'gymnopedie-1',
  'fur-elise',
  'bach-prelude-c',
  'demo',
] as const;

export type DemoSlug = (typeof DEMO_SLUGS)[number];

/** One piece on the built-in zero-to-songs starter path. */
export interface DemoCatalogEntry {
  slug: DemoSlug;
  order: number;
  title: string;
  composer: string;
  kind: 'exercise' | 'public-domain';
  section: 'starter' | 'graduation';
  level: number;
  levelLabel: string;
  hands: 'RH' | 'BOTH';
  handsPath: string;
  measures: number;
  chunks: number;
  /** 0..8, from the worker difficulty analyser. */
  grade: number;
  tempoBpm: number;
  keySignature: string;
  estimatedMinutes: number;
  teaches: string;
  nextSlug: DemoSlug | null;
}

/**
 * Serves prebuilt starter & graduation scores directly from assets so the learner
 * can plug in a USB MIDI piano and practise from zero to songs with no backend,
 * no database and no OMR pipeline.
 *
 * Every `.document.json` was produced by the real `pilearn_worker` `ScoreDocumentBuilder`.
 * The roadmap ladder is generated client-side per chunk, respecting the actual hands
 * present in each chunk (RH-only starter pieces stay RH-only; two-hand pieces step
 * clearly through RH → LH → RH with guide → Both wait-for-me → Both in tempo).
 */
@Injectable({ providedIn: 'root' })
export class DemoScoreService {
  private readonly http = inject(HttpClient);
  private readonly cache = new Map<DemoSlug, Observable<PracticeBundle>>();
  private catalogCache?: Observable<DemoCatalogEntry[]>;

  static isDemo(scoreId: string | null | undefined): boolean {
    return DEMO_SLUGS.includes(scoreId as DemoSlug);
  }

  /** Ordered zero-to-songs starter path shown on the home workspace. */
  catalog(): Observable<DemoCatalogEntry[]> {
    this.catalogCache ??= this.http
      .get<DemoCatalogEntry[]>('assets/demo/catalog.json')
      .pipe(
        map((entries) => [...entries].sort((a, b) => a.order - b.order)),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    return this.catalogCache;
  }

  entryFor(slug: string): Observable<DemoCatalogEntry | null> {
    return this.catalog().pipe(
      map((entries) => entries.find((entry) => entry.slug === slug) ?? null),
    );
  }

  load(slug: string = DEMO_SCORE_ID): Observable<PracticeBundle> {
    const key = (DEMO_SLUGS.includes(slug as DemoSlug) ? slug : DEMO_SCORE_ID) as DemoSlug;

    const existing = this.cache.get(key);
    if (existing) return existing;

    const bundle = forkJoin({
      document: this.http.get<ScoreDocument>(`assets/demo/${key}.document.json`),
      musicXml: this.http.get(`assets/demo/${key}.musicxml`, { responseType: 'text' }),
    }).pipe(
      map(({ document, musicXml }) => ({
        document,
        index: document.alignment,
        musicXml,
        roadmap: this.buildRoadmap(document, key),
      })),
      shareReplay({ bufferSize: 1, refCount: false }),
    );

    this.cache.set(key, bundle);
    return bundle;
  }

  /**
   * Build a beginner-friendly stage ladder for a bundled score.
   *
   * Inspects the actual hands used in each chunk so right-hand-only exercises never
   * ask for empty left-hand stages, and two-hand pieces walk visibly from hands
   * separate (with guide accompaniment) into wait-for-me hands together and tempo ramp.
   */
  buildRoadmap(document: ScoreDocument, slug: string): Roadmap {
    const targetTempo = Math.max(40, document.meta.target_tempo_bpm || 72);
    const globalGrade = document.difficulty?.global_grade ?? 1.5;
    const isBeginnerPiece = globalGrade < 2.8;

    const chunks: RoadmapChunk[] = document.chunks.map((chunk) => {
      const hands = this.handsInChunk(document, chunk.start_measure, chunk.end_measure);
      const hasRight = hands.has('RIGHT');
      const hasLeft = hands.has('LEFT');
      const startPct = isBeginnerPiece
        ? 0.75
        : Math.min(0.85, Math.max(0.5, 1 - 0.06 * chunk.difficulty));
      const startTempo = Math.max(40, this.toGrid(targetTempo * startPct));
      const target = Math.max(startTempo, this.toGrid(targetTempo));

      const stages: RoadmapStage[] = [];
      let ordinal = 0;

      const stage = (
        handMode: RoadmapStage['handMode'],
        tempoBpm: number,
        mode: RoadmapStage['mode'],
        accuracy: number,
        rms: number,
        runs: number,
        goal: string,
        label: string,
        options: { showNoteNames?: boolean; guideOpposingHand?: boolean } = {},
      ): RoadmapStage => ({
        ordinal: ordinal++,
        handMode,
        tempoBpm,
        mode,
        useMetronome: mode !== 'WAIT' && mode !== 'RHYTHM',
        showNoteNames: options.showNoteNames ?? false,
        guideOpposingHand: options.guideOpposingHand ?? false,
        label,
        goal,
        criterion: {
          minPitchAccuracy: accuracy,
          maxTimingRmsMs: rms,
          consecutiveCleanRuns: runs,
          maxErrorsPerMeasure: 2,
        },
        estimatedMinutes: Math.max(2, Math.ceil((chunk.measure_count * 4 * runs * 2.5) / 60)),
      });

      if (hasRight && !hasLeft) {
        // Right-hand-only starter piece: note discovery -> steady tempo -> full tempo.
        stages.push(
          stage(
            'RIGHT',
            startTempo,
            'WAIT',
            0.95,
            0,
            1,
            'Find each right-hand note at your own pace — PiLearn waits on every key.',
            'Right hand · Wait-for-Me',
            { showNoteNames: true },
          ),
        );
        if (startTempo < target) {
          stages.push(
            stage(
              'RIGHT',
              startTempo,
              'FLOW',
              0.9,
              140,
              1,
              `Play the right hand in time with the click at ${startTempo} bpm.`,
              `Right hand · ${startTempo} bpm`,
              { showNoteNames: true },
            ),
          );
        }
        stages.push(
          stage(
            'RIGHT',
            target,
            'FLOW',
            0.95,
            100,
            1,
            `Play the right hand smoothly at full tempo (${target} bpm).`,
            `Right hand · ${target} bpm`,
            { showNoteNames: false },
          ),
        );
      } else if (hasLeft && !hasRight) {
        stages.push(
          stage(
            'LEFT',
            startTempo,
            'WAIT',
            0.95,
            0,
            1,
            'Find each left-hand note at your own pace — PiLearn waits on every key.',
            'Left hand · Wait-for-Me',
            { showNoteNames: true },
          ),
        );
        stages.push(
          stage(
            'LEFT',
            target,
            'FLOW',
            0.95,
            100,
            1,
            `Play the left hand smoothly at full tempo (${target} bpm).`,
            `Left hand · ${target} bpm`,
            { showNoteNames: false },
          ),
        );
      } else {
        // Two-hand progression: RH alone -> LH alone -> Both wait-for-me -> Both tempo ramp.
        // Ordering keeps stage index 3 as the first FLOW stage for existing E2E specs.
        stages.push(
          stage(
            'RIGHT',
            startTempo,
            'WAIT',
            0.95,
            0,
            1,
            'Learn the right-hand notes first — no clock, PiLearn waits for every key.',
            'Right hand · Wait-for-Me',
            { showNoteNames: isBeginnerPiece },
          ),
        );
        stages.push(
          stage(
            'LEFT',
            startTempo,
            'WAIT',
            0.95,
            0,
            1,
            'Learn the left-hand bass line on its own — PiLearn waits for every key.',
            'Left hand · Wait-for-Me',
            { showNoteNames: isBeginnerPiece },
          ),
        );
        stages.push(
          stage(
            'BOTH',
            startTempo,
            'WAIT',
            0.95,
            0,
            1,
            'Combine both hands with no clock — land every vertical alignment cleanly.',
            'Both hands · Wait-for-Me',
            { showNoteNames: isBeginnerPiece },
          ),
        );
        stages.push(
          stage(
            'BOTH',
            startTempo,
            'FLOW',
            0.92,
            130,
            1,
            `Play both hands together in time at ${startTempo} bpm.`,
            `Both hands · ${startTempo} bpm`,
            { showNoteNames: false },
          ),
        );

        let rung = startTempo;
        while (rung < target) {
          rung = Math.max(rung + 5, this.toGrid(rung * 1.15));
          const capped = Math.min(rung, target);
          const isFinal = capped >= target;
          stages.push(
            stage(
              'BOTH',
              capped,
              'FLOW',
              isFinal ? 0.95 : 0.92,
              isFinal ? 90 : 110,
              1,
              isFinal
                ? `Play both hands together at full tempo (${capped} bpm).`
                : `Step up speed: play both hands together at ${capped} bpm.`,
              isFinal ? `Full tempo · ${capped} bpm` : `Both hands · ${capped} bpm`,
            ),
          );
          if (isFinal) break;
        }
      }

      return {
        ordinal: chunk.ordinal,
        startMeasure: chunk.start_measure,
        endMeasure: chunk.end_measure,
        measureCount: chunk.measure_count,
        difficulty: chunk.difficulty,
        label: chunk.label,
        startTempoBpm: startTempo,
        stages,
      };
    });

    const totalStages = chunks.reduce((sum, c) => sum + c.stages.length, 0);
    const estimatedMinutes = chunks.reduce(
      (sum, c) => sum + c.stages.reduce((s, st) => s + st.estimatedMinutes, 0),
      0,
    );

    return {
      scoreId: slug,
      revision: document.revision,
      title: document.meta.title,
      composer: document.meta.composer,
      measureCount: document.meta.measure_count,
      targetTempoBpm: targetTempo,
      globalGrade: document.difficulty?.global_grade ?? null,
      totalStages,
      estimatedMinutes,
      estimatedWeeks: Math.max(1, Math.ceil(estimatedMinutes / 150)),
      requiresReview: false,
      reviewStatus: 'OK',
      chunks,
    };
  }

  private handsInChunk(
    document: ScoreDocument,
    startMeasure: number,
    endMeasure: number,
  ): Set<Hand> {
    const hands = new Set<Hand>();
    for (const step of document.alignment.steps) {
      if (step.measure_index < startMeasure || step.measure_index > endMeasure) continue;
      for (const h of step.hands) {
        if (h === 'RIGHT' || h === 'LEFT') hands.add(h);
      }
    }
    return hands;
  }

  private toGrid(bpm: number): number {
    return Math.round(bpm / 5) * 5;
  }
}
