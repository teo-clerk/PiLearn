import { TestBed } from '@angular/core/testing';
import type { DemoCatalogEntry } from './demo-score.service';
import { StarterProgressService } from './starter-progress.service';

const STORAGE_KEY = 'pilearn.starterProgress.v1';

function entry(slug: DemoCatalogEntry['slug'], order: number): DemoCatalogEntry {
  return {
    slug,
    order,
    title: slug,
    composer: 'Test',
    kind: 'exercise',
    section: 'starter',
    level: order - 1,
    levelLabel: `Step ${order}`,
    hands: 'RH',
    handsPath: 'Right hand only',
    measures: 4,
    chunks: 2,
    grade: 0.5,
    tempoBpm: 60,
    keySignature: 'C major',
    estimatedMinutes: 6,
    teaches: 'Test',
    nextSlug: null,
  };
}

describe('StarterProgressService', () => {
  let service: StarterProgressService;

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    TestBed.configureTestingModule({});
    service = TestBed.inject(StarterProgressService);
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
  });

  it('persists stage progress to localStorage and keeps highest completion', () => {
    service.record('find-middle-c', {
      stageIndex: 2,
      stagesCompleted: 2,
      totalStages: 6,
      accuracy: 0.96,
    });

    expect(service.percentFor('find-middle-c')).toBe(33);
    expect(service.isCompleted('find-middle-c')).toBeFalse();

    // Revisiting stage 0 must never regress completed stages.
    service.record('find-middle-c', {
      stageIndex: 0,
      stagesCompleted: 0,
      totalStages: 6,
      accuracy: 0.85,
    });

    const saved = service.forSlug('find-middle-c');
    expect(saved?.stagesCompleted).toBe(2);
    expect(saved?.bestAccuracy).toBeCloseTo(0.96, 4);
    expect(localStorage.getItem(STORAGE_KEY)).toContain('find-middle-c');
  });

  it('marks a piece completed when all stages are cleared', () => {
    service.record('hot-cross-buns', {
      stageIndex: 5,
      stagesCompleted: 6,
      totalStages: 6,
      accuracy: 1,
    });

    expect(service.isCompleted('hot-cross-buns')).toBeTrue();
    expect(service.percentFor('hot-cross-buns')).toBe(100);
  });

  it('recommends the first piece on a fresh start, then advances along the path', () => {
    const catalog = [
      entry('find-middle-c', 1),
      entry('hot-cross-buns', 2),
      entry('mary-had-a-little-lamb', 3),
    ];

    expect(service.recommendedEntry(catalog)?.slug).toBe('find-middle-c');

    service.record('find-middle-c', {
      stageIndex: 3,
      stagesCompleted: 4,
      totalStages: 4,
    });
    expect(service.recommendedEntry(catalog)?.slug).toBe('hot-cross-buns');

    service.record('mary-had-a-little-lamb', {
      stageIndex: 1,
      stagesCompleted: 1,
      totalStages: 6,
    });
    expect(service.recommendedEntry(catalog)?.slug).toBe('mary-had-a-little-lamb');
  });

  it('drops malformed stored entries and clamps out-of-range fields safely', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        broken: { stageIndex: 'bad', totalStages: 0 },
        'find-middle-c': {
          slug: 'find-middle-c',
          stageIndex: 99,
          stagesCompleted: 2,
          totalStages: 4,
          completed: false,
          bestAccuracy: 1.5,
          lastPracticedAt: '2026-12-26T00:00:00.000Z',
        },
      }),
    );

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const fresh = TestBed.inject(StarterProgressService);

    expect(fresh.forSlug('broken')).toBeNull();
    const valid = fresh.forSlug('find-middle-c');
    expect(valid?.stageIndex).toBe(3);
    expect(valid?.bestAccuracy).toBe(1);
    expect(fresh.percentFor('find-middle-c')).toBe(50);
  });
});
