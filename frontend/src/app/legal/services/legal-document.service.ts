import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { type Observable, map, shareReplay } from 'rxjs';
import { marked } from 'marked';

/** The three documents served under their own top-level routes. */
export const LEGAL_SLUGS = ['legal', 'privacy', 'terms'] as const;
export type LegalSlug = (typeof LEGAL_SLUGS)[number];

/**
 * Serves the legal documents as rendered HTML.
 *
 * Markdown in `assets/legal/` rather than markup in a template: these are documents that
 * get edited by whoever is responsible for them, and requiring an Angular change to fix
 * a sentence in a privacy policy is how privacy policies go stale.
 *
 * Deliberately separate from `BlogService`, which reads `assets/blog/`. A legal notice
 * is not a blog post — it must not appear in a post listing, and it must not disappear
 * because someone reorganised the blog.
 */
@Injectable({ providedIn: 'root' })
export class LegalDocumentService {
  private readonly http = inject(HttpClient);
  private readonly cache = new Map<LegalSlug, Observable<string>>();

  static isLegalSlug(value: string): value is LegalSlug {
    return (LEGAL_SLUGS as readonly string[]).includes(value);
  }

  /**
   * Rendered HTML for one document.
   *
   * Cached because these never change within a session, and a visitor moving between
   * the three pages should not re-fetch and re-parse each one.
   */
  render(slug: LegalSlug): Observable<string> {
    let document = this.cache.get(slug);
    if (!document) {
      document = this.http
        .get(`assets/legal/${slug}.md`, { responseType: 'text' })
        // The source is a file in our own bundle, not user input, so the parser output
        // is trusted here — which is exactly why nothing else may be routed through it.
        .pipe(
          map((markdown) => marked.parse(markdown) as string),
          shareReplay({ bufferSize: 1, refCount: false }),
        );
      this.cache.set(slug, document);
    }
    return document;
  }
}
