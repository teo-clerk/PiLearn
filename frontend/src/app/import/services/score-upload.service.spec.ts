import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
// `timer(0, n)` leaves a periodic task pending; fakeAsync insists it be discarded.
import { TestBed, discardPeriodicTasks, fakeAsync, tick } from '@angular/core/testing';
import { GuestSessionService } from '../../core/session/guest-session.service';
import {
  ScoreUploadService,
  type UploadProgress,
} from './score-upload.service';

/**
 * How an upload answers the server.
 *
 * The bug these cover was reported as "I have to upload the file twice". The cause was
 * classification, not the network: a 503 from our own API means "the transcription
 * worker is still starting, try again", and the client treated it as "no backend" and
 * silently switched to the simulation, which opens the DEMO score. The learner saw the
 * wrong piece and uploaded again, by which point the worker was warm.
 */
describe('ScoreUploadService', () => {
  let service: ScoreUploadService;
  let http: HttpTestingController;

  const file = new File([new Uint8Array([1, 2, 3])], 'prelude.pdf', {
    type: 'application/pdf',
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: GuestSessionService,
          useValue: { sessionId: () => null, remember: () => undefined },
        },
      ],
    });
    service = TestBed.inject(ScoreUploadService);
    http = TestBed.inject(HttpTestingController);
  });

  function collect(): UploadProgress[] {
    const seen: UploadProgress[] = [];
    service.upload(file).subscribe({ next: (u) => seen.push(u), error: () => undefined });
    return seen;
  }

  function flushUpload(status: number, body: object = {}): void {
    http.expectOne((r) => r.url.endsWith('/api/v1/scores/upload')).flush(body, {
      status,
      statusText: String(status),
    });
  }

  it('re-sends the upload itself when the worker is still starting', fakeAsync(() => {
    const seen = collect();

    flushUpload(503, { detail: { code: 'WORKER_UNREACHABLE' } });
    tick(0);

    // It says so rather than appearing frozen.
    expect(seen.some((u) => u.message.includes('starting up'))).toBeTrue();
    expect(seen.every((u) => !u.simulated)).toBeTrue();

    // And it actually tries again, without the learner doing anything.
    tick(2000);
    flushUpload(202, { scoreId: 'abc', jobId: 'job-1' });
    tick(0);

    const poll = http.expectOne((r) => r.url.endsWith('/api/v1/scores/abc/status'));
    poll.flush({ scoreId: 'abc', status: 'READY', revision: 1 });
    tick(0);

    const done = seen.at(-1)!;
    expect(done.stage).toBe('DONE');
    expect(done.scoreId).toBe('abc');
    expect(done.simulated).toBeFalse();
    discardPeriodicTasks();
  }));

  /**
   * A rejection is a real answer and must reach the learner. Simulating here is what
   * silently opened the demo score in place of their own file.
   */
  it('surfaces a worker rejection instead of simulating', fakeAsync(() => {
    let failure: unknown = null;
    service.upload(file).subscribe({ error: (e: unknown) => (failure = e) });

    flushUpload(502, { detail: { code: 'REJECTED', message: 'Not sheet music.' } });
    tick(0);

    expect(failure).withContext('a 502 must not be swallowed').not.toBeNull();
    expect((failure as { code: string }).code).toBe('REJECTED');
  }));

  it('still simulates when nothing answers at all', fakeAsync(() => {
    const seen = collect();

    http
      .expectOne((r) => r.url.endsWith('/api/v1/scores/upload'))
      .error(new ProgressEvent('error'), { status: 0, statusText: 'offline' });
    tick(5000);

    expect(seen.at(-1)?.simulated).toBeTrue();
    expect(seen.at(-1)?.scoreId).toBe('demo');
  }));

  /**
   * Once a real score id exists, the job is running. A dropped poll must not abandon
   * it — and must never fall back to the demo, which would replace the learner's own
   * piece with a different one.
   */
  it('rides out a failed status poll rather than abandoning the job', fakeAsync(() => {
    const seen = collect();

    flushUpload(202, { scoreId: 'abc', jobId: 'job-1' });
    tick(0);

    http
      .expectOne((r) => r.url.endsWith('/api/v1/scores/abc/status'))
      .flush({}, { status: 503, statusText: 'warming' });
    tick(0);
    expect(seen.at(-1)?.simulated).toBeFalse();

    tick(1200);
    http
      .expectOne((r) => r.url.endsWith('/api/v1/scores/abc/status'))
      .flush({ scoreId: 'abc', status: 'READY', revision: 1 });
    tick(0);

    expect(seen.at(-1)?.stage).toBe('DONE');
    expect(seen.at(-1)?.scoreId).toBe('abc');
    discardPeriodicTasks();
  }));

  afterEach(() => {
    http.verify({ ignoreCancelled: true });
  });
});
