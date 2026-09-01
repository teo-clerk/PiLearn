import { Injectable, signal } from '@angular/core';

/**
 * Whether a count-in is currently sounding.
 *
 * A leaf with no dependencies, because the two services that need it point at each
 * other: `PracticeAudioService` owns the count-in and already injects
 * `PracticeSessionService`, and the session's `recordNote` must decline taps while the
 * count-in runs — injecting the audio service back into the session would be a cycle.
 */
@Injectable({ providedIn: 'root' })
export class CountInStateService {
  private readonly countingInState = signal(false);

  readonly countingIn = this.countingInState.asReadonly();

  setCountingIn(value: boolean): void {
    this.countingInState.set(value);
  }
}
