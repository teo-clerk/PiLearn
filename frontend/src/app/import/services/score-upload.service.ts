import { HttpClient, HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  Observable,
  type Subscriber,
  catchError,
  concat,
  delay,
  map,
  of,
  switchMap,
  throwError,
  timer,
} from 'rxjs';
import { GuestSessionService } from '../../core/session/guest-session.service';
import { environment } from '../../../environments/environment';

/** The four stages a learner sees while a score is ingested. */
export type UploadStage = 'UPLOAD' | 'RECOGNISE' | 'ANALYSE' | 'PLAN' | 'DONE';

export interface UploadProgress {
  stage: UploadStage;
  /** 0..1 across the whole job, not within the stage. */
  progress: number;
  message: string;
  /** True when the backend is unreachable and this is a simulated run. */
  simulated: boolean;
  /** Set on DONE — where to send the learner. */
  scoreId?: string;
  /** Pages the OMR could not read. Non-empty means bars are missing. */
  droppedPages?: number[];
}

export class UploadUnavailableError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'UploadUnavailableError';
  }
}

export class UploadFailedError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly droppedPages: number[] = [],
  ) {
    super(message);
    this.name = 'UploadFailedError';
  }
}

const STAGE_LABELS: Record<UploadStage, string> = {
  UPLOAD: 'Uploading file & inspecting pages…',
  RECOGNISE: 'Running OMR transcription — detecting staves, voices & notes…',
  ANALYSE: 'Segmenting musical phrases & scoring measure difficulty…',
  PLAN: 'Generating your practice roadmap…',
  DONE: 'Ready',
};

/** Fraction complete once each stage finishes. Recognition is the long pole. */
const STAGE_PROGRESS: Record<UploadStage, number> = {
  UPLOAD: 0.15,
  RECOGNISE: 0.6,
  ANALYSE: 0.85,
  PLAN: 0.97,
  DONE: 1,
};

/**
 * Uploads a score and reports ingestion progress.
 *
 * Two paths, and the caller cannot tell them apart except by the `simulated` flag:
 *
 *  - REAL: POST to the API, then poll the job until it reaches a terminal state.
 *  - SIMULATED: when the backend is unreachable, walk the same four stages over ~3s
 *    and hand back the demo score.
 *
 * The simulation exists because the frontend is routinely developed with no backend
 * running, and an upload button that hangs forever is indistinguishable from a broken
 * one. It is deliberately labelled in the UI — a fallback that pretends to be the real
 * thing would be worse than no fallback.
 */
@Injectable({ providedIn: 'root' })
export class ScoreUploadService {
  private readonly http = inject(HttpClient);
  private readonly guestSession = inject(GuestSessionService);
  private readonly baseUrl = environment.api;

  /** Poll interval while a real job runs. */
  private static readonly POLL_MS = 1200;
  /** Give up on a job that never terminates rather than polling forever. */
  private static readonly MAX_POLLS = 300;
  /** How many times to re-send an upload the worker was too cold to accept. */
  private static readonly MAX_WARMUP_RETRIES = 3;
  /** Multiplied by the attempt number, so waits go 2s, 4s, 6s. */
  private static readonly WARMUP_BACKOFF_MS = 2000;
  /** Consecutive failed status polls tolerated before the job is declared lost. */
  private static readonly MAX_POLL_FAILURES = 5;

  upload(file: File, title?: string, composer?: string): Observable<UploadProgress> {
    const form = new FormData();
    form.append('file', file);
    form.append('title', title || file.name.replace(/\.[^.]+$/, ''));
    form.append('composer', composer || 'Unknown');

    // Sent without a token when the visitor is not signed in. The backend attaches such
    // an upload to a guest owner rather than refusing it — requiring an account before
    // the learner has seen the product work is the wrong order.
    const existingSession = this.guestSession.sessionId();
    if (existingSession) {
      form.append('guestSessionId', existingSession);
    }

    return this.attempt(form, 0);
  }

  /**
   * One upload attempt, retrying itself while the worker is still starting.
   *
   * The retry is the fix for "I had to upload it twice". A cold worker answers the
   * first upload with 503 and the message "please try again in a moment" — advice the
   * learner had to follow manually, and could only follow by chance, because the
   * previous code turned that 503 into a silent simulated run that opened the demo
   * score. The client now takes that advice itself.
   *
   * Bounded, and it emits a status line before each wait: an upload that appears
   * frozen for six seconds is not an improvement on one that fails fast.
   */
  private attempt(form: FormData, attemptIndex: number): Observable<UploadProgress> {
    return this.postAndPoll(form).pipe(
      catchError((error: unknown) => {
        if (
          this.isWorkerWarmingUp(error) &&
          attemptIndex < ScoreUploadService.MAX_WARMUP_RETRIES
        ) {
          const waitMs = ScoreUploadService.WARMUP_BACKOFF_MS * (attemptIndex + 1);
          return concat(
            of<UploadProgress>({
              stage: 'UPLOAD',
              progress: STAGE_PROGRESS.UPLOAD,
              message: 'The transcription service is starting up — retrying…',
              simulated: false,
            }),
            timer(waitMs).pipe(switchMap(() => this.attempt(form, attemptIndex + 1))),
          );
        }

        if (this.isUnreachable(error)) {
          return this.simulate();
        }
        return throwError(() => this.toFailure(error));
      }),
    );
  }

  /** POST the file, then follow the job it created through to a terminal state. */
  private postAndPoll(form: FormData): Observable<UploadProgress> {
    return this.http
      .post<UploadAcceptedResponse>(
        `${this.baseUrl}/api/v1/scores/upload`,
        form,
        { reportProgress: true, observe: 'events' },
      )
      .pipe(
        // Upload byte progress is real information — show it rather than a spinner.
        map((event) => {
          if (event.type === HttpEventType.UploadProgress && event.total) {
            const fraction = event.loaded / event.total;
            return {
              kind: 'progress' as const,
              value: {
                stage: 'UPLOAD' as UploadStage,
                progress: fraction * STAGE_PROGRESS.UPLOAD,
                message: STAGE_LABELS.UPLOAD,
                simulated: false,
              },
            };
          }
          if (event.type === HttpEventType.Response && event.body) {
            // Remember the identity the backend issued, so the next anonymous upload
            // from this browser belongs to the same visitor.
            this.guestSession.remember(event.body.guestSessionId);
            return { kind: 'accepted' as const, value: event.body };
          }
          return { kind: 'ignore' as const };
        }),
        switchMap((step) => {
          if (step.kind === 'progress') return of(step.value);
          if (step.kind === 'accepted') return this.pollStatus(step.value.scoreId);
          return of<UploadProgress>();
        }),
      );
  }

  /**
   * Poll the backend until ingestion terminates.
   *
   * Deliberately `/api/v1/scores/{scoreId}/status` rather than the worker's own job
   * endpoint: the worker stays private behind the API, and the status vocabulary
   * (QUEUED / PROCESSING / READY / REVIEW_REQUIRED / FAILED) stays stable even when the
   * pipeline's internal stages change.
   */
  private pollStatus(scoreId: string): Observable<UploadProgress> {
    // Consecutive failed polls. A local counter for one stream, not shared state:
    // it exists so a single blip is tolerated while a genuinely dead backend is not.
    let consecutiveFailures = 0;

    return timer(0, ScoreUploadService.POLL_MS).pipe(
      switchMap((tick) => {
        if (tick > ScoreUploadService.MAX_POLLS) {
          return throwError(
            () =>
              new UploadFailedError(
                'Processing is taking longer than expected. The job may still finish — ' +
                  'check the library in a few minutes.',
                'TIMEOUT',
              ),
          );
        }

        return this.http
          .get<ScoreStatusResponse>(`${this.baseUrl}/api/v1/scores/${scoreId}/status`)
          .pipe(
            map((status) => {
              consecutiveFailures = 0;
              return this.toProgress(status, scoreId);
            }),
            catchError((error: unknown) => {
              // The upload was accepted, so the job exists and is almost certainly
              // still running. A dropped poll — a restarting API, a momentary 5xx, a
              // 404 before the row is readable — is not a reason to abandon it and
              // send the learner somewhere else. Report "still working" and try the
              // next tick, and only give up once several in a row have failed.
              if (this.isTransientPollFailure(error)) {
                consecutiveFailures += 1;
                if (consecutiveFailures <= ScoreUploadService.MAX_POLL_FAILURES) {
                  return of<UploadProgress>({
                    stage: 'RECOGNISE',
                    progress: STAGE_PROGRESS.UPLOAD,
                    message: 'Waiting for the transcription service…',
                    simulated: false,
                  });
                }
              }
              return throwError(() => error);
            }),
          );
      }),
      // Complete the stream once a terminal state is reported.
      takeUntilDone(),
      catchError((error: unknown) => {
        if (error instanceof UploadFailedError) return throwError(() => error);
        // Never simulate from here. By this point a real score id exists, and
        // switching to the demo would silently replace the learner's own piece with
        // a different one — the same failure mode as the 503 path above.
        return throwError(() => this.toFailure(error));
      }),
    );
  }

  /** A failed status poll that says nothing about whether the job is still alive. */
  private isTransientPollFailure(error: unknown): boolean {
    if (!(error instanceof HttpErrorResponse)) return false;
    return error.status === 0 || error.status === 404 || error.status >= 500;
  }

  private toProgress(status: ScoreStatusResponse, scoreId: string): UploadProgress {
    const dropped = status.droppedPages ?? [];

    if (status.status === 'FAILED') {
      throw new UploadFailedError(
        status.errorDetail || 'The score could not be processed.',
        status.errorCode || 'PIPELINE_FAILED',
        dropped,
      );
    }

    // READY and REVIEW_REQUIRED are both terminal and both navigable — a partially
    // recognised score is still practisable, and the practice surface shows its own
    // review banner. Refusing to open it would strand the learner on this screen.
    if (status.status === 'READY' || status.status === 'REVIEW_REQUIRED') {
      return {
        stage: 'DONE',
        progress: 1,
        message: STAGE_LABELS.DONE,
        simulated: false,
        scoreId,
        droppedPages: dropped,
      };
    }

    const stage = this.mapStage(status.stage);
    return {
      stage,
      progress: Math.max(status.progress ?? 0, STAGE_PROGRESS.UPLOAD),
      message: status.message || STAGE_LABELS[stage],
      simulated: false,
      droppedPages: dropped,
    };
  }

  /** Worker pipeline stage → the four stages the UI shows. */
  private mapStage(stage: string | undefined): UploadStage {
    switch (stage) {
      case 'INTAKE':
      case 'RASTERISE':
        return 'UPLOAD';
      case 'RECOGNISE':
      case 'MERGE':
      case 'NORMALISE':
        return 'RECOGNISE';
      case 'VALIDATE':
      case 'ENRICH':
      case 'BUILD':
        return 'ANALYSE';
      case 'ANALYSE':
        return 'PLAN';
      case 'QUEUED':
      case 'NONE':
        return 'UPLOAD';
      default:
        return 'RECOGNISE';
    }
  }

  /**
   * Walk the four stages without a backend.
   *
   * Timings roughly mirror a real single-page run so the stepper does not feel fake,
   * and every emission carries `simulated: true` so the UI must acknowledge it.
   */
  private simulate(): Observable<UploadProgress> {
    const step = (stage: UploadStage, ms: number): Observable<UploadProgress> =>
      of<UploadProgress>({
        stage,
        progress: STAGE_PROGRESS[stage],
        message: STAGE_LABELS[stage],
        simulated: true,
      }).pipe(delay(ms));

    return concat(
      step('UPLOAD', 400),
      step('RECOGNISE', 1200),
      step('ANALYSE', 800),
      step('PLAN', 500),
      of<UploadProgress>({
        stage: 'DONE',
        progress: 1,
        message: STAGE_LABELS.DONE,
        simulated: true,
        scoreId: 'demo',
      }).pipe(delay(300)),
    );
  }

  /**
   * Is this "the server is not there", as opposed to "the server said no"?
   *
   * Status 0 is a network-level failure; 404 means the upload route does not exist,
   * which during this migration means the backend predates it. In both cases nothing
   * answered, and simulating is more useful than an error.
   *
   * 502 and 503 used to be in this list, and that is what made every first upload
   * appear to need a second one. Those are answers from a backend that is very much
   * there: 503 is "the transcription worker is still starting, try again", 502 is
   * "the worker rejected this file". Treating them as absence meant the very first
   * upload after a cold start silently switched to the simulation, walked a fake
   * stepper, and opened the DEMO score. The learner, seeing the wrong piece, uploaded
   * again — by which time the worker was warm and it worked. Hence "you have to
   * upload it twice".
   */
  private isUnreachable(error: unknown): boolean {
    return (
      error instanceof HttpErrorResponse && (error.status === 0 || error.status === 404)
    );
  }

  /**
   * A 503 from our own API means the worker is warming up and the request is worth
   * repeating. Retrying here rather than asking the learner to is the whole point:
   * they cannot tell a warming worker from a broken one, and the backend already
   * told us which this is.
   */
  private isWorkerWarmingUp(error: unknown): boolean {
    return error instanceof HttpErrorResponse && error.status === 503;
  }

  private toFailure(error: unknown): UploadFailedError {
    if (error instanceof UploadFailedError) return error;

    if (error instanceof HttpErrorResponse) {
      const detail = (error.error as { detail?: { code?: string; message?: string } })?.detail;
      return new UploadFailedError(
        detail?.message || `The server rejected the upload (${error.status}).`,
        detail?.code || `HTTP_${error.status}`,
      );
    }

    return new UploadFailedError(
      error instanceof Error ? error.message : 'Something went wrong during upload.',
      'UNKNOWN',
    );
  }
}

/** Mirrors `UploadAcceptedResponse` on the backend. */
interface UploadAcceptedResponse {
  scoreId: string;
  jobId: string;
  status?: string;
  /** Present only for anonymous uploads. */
  guestSessionId?: string | null;
}

/** Mirrors `ScoreStatusResponse` on the backend. */
interface ScoreStatusResponse {
  scoreId: string;
  status: 'QUEUED' | 'PROCESSING' | 'READY' | 'REVIEW_REQUIRED' | 'FAILED';
  stage?: string;
  progress?: number;
  message?: string;
  revision?: number | null;
  sourcePages?: number | null;
  recognisedPages?: number | null;
  droppedPages?: number[];
  warningCount?: number;
  errorCode?: string;
  errorDetail?: string;
}

/**
 * Complete the stream after the first DONE emission.
 *
 * Written by hand rather than `takeWhile(..., true)` so the terminal value is emitted
 * AND the polling timer is torn down — `takeWhile` alone would keep polling a finished
 * job forever.
 */
function takeUntilDone() {
  return (source: Observable<UploadProgress>): Observable<UploadProgress> =>
    new Observable<UploadProgress>((subscriber: Subscriber<UploadProgress>) => {
      const subscription = source.subscribe({
        next: (value) => {
          subscriber.next(value);
          if (value.stage === 'DONE') subscriber.complete();
        },
        error: (error) => subscriber.error(error),
        complete: () => subscriber.complete(),
      });
      return () => subscription.unsubscribe();
    });
}
