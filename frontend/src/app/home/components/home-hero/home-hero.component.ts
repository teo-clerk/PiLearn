import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DemoCatalogEntry } from '../../../core/score/demo-score.service';
import { MidiTesterComponent } from '../../../shared/components/midi-tester/midi-tester.component';

/**
 * Practice-first top HUD workspace.
 *
 * Replaces the generic SaaS landing hero with what a solo learner actually opens
 * PiLearn for: today's next piece on the starter path (with one-click resume)
 * paired directly beside the live USB MIDI status & key-test strip.
 */
@Component({
  selector: 'app-home-hero',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MidiTesterComponent],
  templateUrl: './home-hero.component.html',
  styleUrl: './home-hero.component.css',
})
export class HomeHeroComponent {
  readonly recommended = input<DemoCatalogEntry | null>(null);
  readonly recommendedProgress = input<number>(0);
  readonly completedCount = input<number>(0);
  readonly totalCount = input<number>(9);

  readonly startPiece = output<string>();

  readonly hasStartedPath = computed(
    () => this.completedCount() > 0 || this.recommendedProgress() > 0,
  );

  readonly primaryCta = computed(() => {
    const piece = this.recommended();
    if (!piece) return 'Open practice surface';
    if (this.recommendedProgress() > 0) return `Resume Step ${piece.order}`;
    if (this.completedCount() > 0) return `Start Step ${piece.order}`;
    return 'Start from zero · Step 1';
  });

  readonly overallPercent = computed(() => {
    const total = this.totalCount();
    return total > 0 ? Math.round((this.completedCount() / total) * 100) : 0;
  });

  onStart(): void {
    const slug = this.recommended()?.slug ?? 'find-middle-c';
    this.startPiece.emit(slug);
  }
}
