import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { type LegalSlug, LegalDocumentService } from '../../services/legal-document.service';

/** Page title and description per document, so each route has its own metadata. */
const META: Record<LegalSlug, { title: string; description: string }> = {
  legal: {
    title: 'Legal notice — PiLearn',
    description: 'Who operates PiLearn, and where to find its terms and privacy policy.',
  },
  privacy: {
    title: 'Privacy policy — PiLearn',
    description:
      'What PiLearn collects and why. Sheet music you upload stays private and is ' +
      'never published without your explicit consent.',
  },
  terms: {
    title: 'Terms of service — PiLearn',
    description: 'The rules of using PiLearn, on both sides.',
  },
};

/**
 * One legal document, rendered from markdown.
 *
 * `document` binds straight from the route via `withComponentInputBinding`, so the three
 * routes are three data values rather than three near-identical components.
 */
@Component({
  selector: 'app-legal-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncPipe, RouterLink],
  templateUrl: './legal-page.component.html',
  styleUrl: './legal-page.component.css',
})
export class LegalPageComponent {
  private readonly documents = inject(LegalDocumentService);
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);

  readonly document = input.required<LegalSlug>();

  /**
   * Derived rather than assigned in the constructor: a required signal input has no
   * value until the first change detection pass, so a field initialiser that reads it
   * throws before the page ever renders.
   */
  readonly html = computed(() => this.documents.render(this.document()));

  /** Which of the three is showing, for the sibling links. */
  readonly current = computed(() => this.document());

  constructor() {
    effect(() => {
      const meta = META[this.document()];
      this.title.setTitle(meta.title);
      this.meta.updateTag({ name: 'description', content: meta.description });
    });
  }
}
