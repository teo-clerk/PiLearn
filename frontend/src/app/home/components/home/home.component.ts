import { isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta, Title } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { catchError, of } from 'rxjs';
import { UserProfileService } from '../../../core/profile/user-profile.service';
import {
  type DemoCatalogEntry,
  DemoScoreService,
} from '../../../core/score/demo-score.service';
import { StarterProgressService } from '../../../core/score/starter-progress.service';
import { SkillOnboardingComponent } from '../../../onboarding/components/skill-onboarding/skill-onboarding.component';
import { DemoCardComponent } from '../demo-card/demo-card.component';
import { HomeHeroComponent } from '../home-hero/home-hero.component';

/**
 * Practice-first solo learner home workspace.
 *
 * Opens directly on today's next piece + live USB MIDI check, followed by the
 * ordered zero-to-songs starter path (RH exercises -> first melodies -> LH
 * introduction -> hands together -> graduation classics), with local-first
 * progress saved in browser storage and optional PDF/MusicXML upload below.
 */
@Component({
  selector: 'app-home',
  standalone: true,
  imports: [RouterLink, DemoCardComponent, HomeHeroComponent, SkillOnboardingComponent],
  templateUrl: './home.component.html',
  styleUrl: './home.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeComponent {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly demoService = inject(DemoScoreService);
  private readonly starterProgress = inject(StarterProgressService);
  private readonly title = inject(Title);
  private readonly profileService = inject(UserProfileService);
  private readonly meta = inject(Meta);

  private static readonly ACCEPTED = ['.pdf', '.musicxml', '.xml', '.mxl', '.mid', '.midi'];
  private static readonly MAX_BYTES = 50 * 1024 * 1024;

  readonly isDragging = signal(false);
  readonly uploadError = signal<string | null>(null);

  readonly catalog = toSignal(
    this.demoService.catalog().pipe(catchError(() => of([] as DemoCatalogEntry[]))),
    { initialValue: [] as DemoCatalogEntry[] },
  );

  readonly starterPieces = computed(() =>
    this.catalog().filter((item) => item.section === 'starter'),
  );

  readonly graduationPieces = computed(() =>
    this.catalog().filter((item) => item.section === 'graduation'),
  );

  readonly recommended = computed(() =>
    this.starterProgress.recommendedEntry(this.catalog()),
  );

  readonly recommendedProgress = computed(() => {
    const rec = this.recommended();
    return rec ? this.starterProgress.percentFor(rec.slug) : 0;
  });

  readonly completedCount = computed(() =>
    this.starterProgress.completedCount(this.catalog()),
  );

  readonly hasAnyProgress = computed(
    () => Object.keys(this.starterProgress.entries()).length > 0,
  );

  private readonly dismissed = signal(false);
  readonly showOnboarding = computed(
    () => !this.dismissed() && this.profileService.needsOnboarding(),
  );

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.profileService.load().subscribe();
    }

    this.title.setTitle('PiLearn — Zero to Songs Piano Practice HUD');
    this.meta.updateTag({
      name: 'description',
      content:
        'Local-first piano practice HUD with USB MIDI support and an ordered starter path from Middle C to classical songs.',
    });
  }

  onOnboardingDone(): void {
    this.dismissed.set(true);
  }

  progressFor(slug: string): number {
    return this.starterProgress.percentFor(slug);
  }

  isCompleted(slug: string): boolean {
    return this.starterProgress.isCompleted(slug);
  }

  bestAccuracyFor(slug: string): number | null {
    return this.starterProgress.forSlug(slug)?.bestAccuracy ?? null;
  }

  practice(slug: string): void {
    void this.router.navigate(['/practice', slug]);
  }

  resetStarterProgress(): void {
    this.starterProgress.reset();
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) this.acceptFile(file);
  }

  onFileInput(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) this.acceptFile(file);
  }

  private acceptFile(file: File): void {
    this.uploadError.set(null);
    const name = file.name.toLowerCase();
    if (!HomeComponent.ACCEPTED.some((ext) => name.endsWith(ext))) {
      this.uploadError.set('Unsupported file type. Drop a PDF, MusicXML, or MIDI score.');
      return;
    }
    if (file.size > HomeComponent.MAX_BYTES) {
      this.uploadError.set('File is over 50 MB. Try a smaller score.');
      return;
    }
    if (!isPlatformBrowser(this.platformId)) return;
    void this.router.navigate(['/import'], { state: { droppedFile: file } });
  }
}
