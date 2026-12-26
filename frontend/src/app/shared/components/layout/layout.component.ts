import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, computed, inject } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { map, Observable, tap } from 'rxjs';
import versionInfo from '../../../../assets/version.json';
import { AuthService } from '../../../account/services/auth.service';
import { BreadcrumbService } from '../../services/breadcrumb.service';
import { MidiServiceService } from '../../services/midi-service.service';

@Component({
  selector: 'app-layout',
  imports: [RouterModule, CommonModule],
  templateUrl: './layout.component.html',
  styleUrl: './layout.component.css',
})
export class LayoutComponent {
  readonly version = versionInfo;

  private readonly midiService = inject(MidiServiceService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly authService = inject(AuthService);

  readonly breadcrumbService = inject(BreadcrumbService);
  readonly router = inject(Router);

  readonly midiState = this.midiService.midiAccessState;
  readonly midiConnected = this.midiService.hasConnectedInput;
  readonly midiDeviceName = this.midiService.activeInputName;

  readonly midiStatusClass = computed(() => {
    const state = this.midiState();
    if (state === 'requesting') return 'midi--searching';
    if (state === 'denied') return 'midi--blocked';
    if (state === 'unsupported') return 'midi--unsupported';
    return this.midiConnected() ? 'midi--on' : '';
  });

  readonly midiLabel = computed(() => {
    const state = this.midiState();
    if (state === 'requesting') return 'Searching MIDI…';
    if (state === 'denied') return 'MIDI blocked';
    if (state === 'unsupported') return 'MIDI: Chrome only';
    if (this.midiConnected()) return this.midiDeviceName() ?? 'USB MIDI connected';
    return 'No USB MIDI';
  });

  readonly midiTitle = computed(() => {
    const state = this.midiState();
    if (state === 'denied') {
      return 'MIDI permission denied — click address bar icon → Site settings → MIDI devices → Allow, then reload';
    }
    if (state === 'unsupported') {
      return 'WebMIDI requires Chrome, Chromium, or Brave on localhost';
    }
    if (this.midiConnected()) {
      return `Connected to ${this.midiDeviceName() ?? 'USB MIDI keyboard'}`;
    }
    return 'Plug in a USB MIDI keyboard (hot-plug supported), or practise with QWERTY / touch';
  });

  readonly isLoggedIn$: Observable<boolean>;
  readonly username$: Observable<string | null>;

  constructor() {
    this.isLoggedIn$ = this.authService.isLoggedIn;
    this.username$ = this.authService.getUserInfo().pipe(
      tap((user) => {
        if (user?.name && isPlatformBrowser(this.platformId)) {
          localStorage.setItem('username', user.name);
        }
      }),
      map((user) => user?.name || null),
    );

    if (isPlatformBrowser(this.platformId)) {
      void this.midiService.ensureMidiAccess();
    }
  }

  logout(): void {
    this.authService.logout();
  }
}
