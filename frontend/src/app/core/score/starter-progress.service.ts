import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import type { DemoCatalogEntry } from './demo-score.service';

export interface StarterPieceProgress {
  slug: string;
  stageIndex: number;
  stagesCompleted: number;
  totalStages: number;
  completed: boolean;
  bestAccuracy: number | null;
  lastPracticedAt: string;
}

export interface StarterProgressUpdate {
  stageIndex: number;
  stagesCompleted?: number;
  totalStages: number;
  accuracy?: number;
}

const STORAGE_KEY = 'pilearn.starterProgress.v1';

/**
 * Local-first progress store for built-in starter & graduation pieces.
 *
 * Keeps solo learner progress in browser `localStorage` so the zero-to-songs path
 * works with zero backend or account requirements. Highest progress wins so revisiting
 * an early stage never erases completed ground.
 */
@Injectable({ providedIn: 'root' })
export class StarterProgressService {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly entriesState = signal<Readonly<Record<string, StarterPieceProgress>>>(
    this.readStorage(),
  );

  readonly entries = this.entriesState.asReadonly();

  forSlug(slug: string): StarterPieceProgress | null {
    return this.entriesState()[slug] ?? null;
  }

  percentFor(slug: string): number {
    const entry = this.entriesState()[slug];
    if (!entry || entry.totalStages <= 0) return 0;
    if (entry.completed) return 100;
    return Math.min(100, Math.round((entry.stagesCompleted / entry.totalStages) * 100));
  }

  isCompleted(slug: string): boolean {
    return this.entriesState()[slug]?.completed === true;
  }

  completedCount(catalog: readonly DemoCatalogEntry[]): number {
    const map = this.entriesState();
    return catalog.filter((item) => map[item.slug]?.completed === true).length;
  }

  /**
   * Pick "today's piece" for the Continue Path banner:
   * 1. Most recently practised piece that is not yet completed,
   * 2. Otherwise the first uncompleted piece in path order,
   * 3. Otherwise the first piece in the catalog.
   */
  recommendedEntry(catalog: readonly DemoCatalogEntry[]): DemoCatalogEntry | null {
    if (catalog.length === 0) return null;
    const ordered = [...catalog].sort((a, b) => a.order - b.order);
    const map = this.entriesState();

    const inProgress = ordered
      .filter((item) => {
        const p = map[item.slug];
        return p !== undefined && !p.completed;
      })
      .sort((a, b) =>
        (map[b.slug]?.lastPracticedAt ?? '').localeCompare(map[a.slug]?.lastPracticedAt ?? ''),
      );
    if (inProgress.length > 0) return inProgress[0];

    const firstUnfinished = ordered.find((item) => !map[item.slug]?.completed);
    return firstUnfinished ?? ordered[0];
  }

  record(slug: string, update: StarterProgressUpdate): StarterPieceProgress {
    const prev = this.entriesState()[slug];
    const totalStages = Math.max(1, update.totalStages);
    const stagesCompleted = Math.min(
      totalStages,
      Math.max(prev?.stagesCompleted ?? 0, update.stagesCompleted ?? 0),
    );
    const completed = prev?.completed === true || stagesCompleted >= totalStages;
    const bestAccuracy =
      update.accuracy === undefined
        ? (prev?.bestAccuracy ?? null)
        : Math.max(prev?.bestAccuracy ?? 0, Math.min(1, Math.max(0, update.accuracy)));

    const next: StarterPieceProgress = {
      slug,
      stageIndex: Math.max(0, Math.min(totalStages - 1, update.stageIndex)),
      stagesCompleted,
      totalStages,
      completed,
      bestAccuracy,
      lastPracticedAt: new Date().toISOString(),
    };

    const updated = { ...this.entriesState(), [slug]: next };
    this.entriesState.set(updated);
    this.writeStorage(updated);
    return next;
  }

  reset(): void {
    this.entriesState.set({});
    if (this.isBrowser) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage blocked — in-memory state already cleared.
      }
    }
  }

  private readStorage(): Readonly<Record<string, StarterPieceProgress>> {
    if (!this.isBrowser) return {};
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

      const valid: Record<string, StarterPieceProgress> = {};
      for (const [key, item] of Object.entries(parsed as Record<string, unknown>)) {
        const sanitized = this.sanitizeEntry(key, item);
        if (sanitized) valid[key] = sanitized;
      }
      return valid;
    } catch {
      // Corrupt storage should never break the app.
    }
    return {};
  }

  private sanitizeEntry(key: string, value: unknown): StarterPieceProgress | null {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const totalStages = Number(raw['totalStages']);
    const stageIndex = Number(raw['stageIndex']);
    const stagesCompleted = Number(raw['stagesCompleted']);
    if (
      !Number.isFinite(totalStages) ||
      totalStages < 1 ||
      !Number.isFinite(stageIndex) ||
      !Number.isFinite(stagesCompleted) ||
      typeof raw['completed'] !== 'boolean' ||
      typeof raw['lastPracticedAt'] !== 'string'
    ) {
      return null;
    }

    const total = Math.floor(totalStages);
    const done = Math.max(0, Math.min(total, Math.floor(stagesCompleted)));
    const idx = Math.max(0, Math.min(total - 1, Math.floor(stageIndex)));
    const rawAcc = raw['bestAccuracy'];
    const bestAccuracy =
      rawAcc === null || rawAcc === undefined
        ? null
        : typeof rawAcc === 'number' && Number.isFinite(rawAcc)
          ? Math.max(0, Math.min(1, rawAcc))
          : null;

    return {
      slug: typeof raw['slug'] === 'string' && raw['slug'] ? raw['slug'] : key,
      stageIndex: idx,
      stagesCompleted: done,
      totalStages: total,
      completed: raw['completed'] || done >= total,
      bestAccuracy,
      lastPracticedAt: raw['lastPracticedAt'],
    };
  }

  private writeStorage(entries: Readonly<Record<string, StarterPieceProgress>>): void {
    if (!this.isBrowser) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Quota exceeded or private mode — keep in-memory state.
    }
  }
}
