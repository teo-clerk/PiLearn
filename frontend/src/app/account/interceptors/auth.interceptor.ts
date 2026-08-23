import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError } from 'rxjs/operators';
import { throwError } from 'rxjs';
import { SessionStorageService } from '../services/session-storage.service';

/**
 * Marks a request whose failure must never move the learner.
 *
 * For background work the app does on the learner's behalf — a progress checkpoint, a
 * telemetry ping — the caller has already decided the failure is not worth interrupting
 * anyone for. Set this and the interceptor stays out of the way.
 */
export const SKIP_AUTH_REDIRECT = new HttpContextToken<boolean>(() => false);

const LOGIN_ROUTE = '/account/login';

/**
 * Send the visitor back to sign in when their session is no longer good.
 *
 * Two things it deliberately does NOT do, both of which it used to:
 *
 * Guests are left alone. Someone who has never signed in has no session to expire and
 * no account to sign back into, so clearing storage and routing them to a login form
 * takes them away from whatever they were doing and offers nothing in return. A guest
 * finishing a practice exercise on a score attached to a different browser session got
 * a perfectly correct 403 from the checkpoint endpoint and was thrown off the practice
 * surface onto the login page, mid-attempt, with the run they had just completed lost.
 *
 * Background requests are left alone. A checkpoint that cannot be saved costs the
 * learner their place, not their work; navigating away over it costs them both.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const router = inject(Router);
  const sessionStorage = inject(SessionStorageService);

  return next(req).pipe(
    catchError((error: unknown) => {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      const rejectsSession = status === 401 || status === 403;
      const isBackground = req.context.get(SKIP_AUTH_REDIRECT);
      // Spring answers an expired cookie with 403 rather than 401, so both statuses
      // have to count — which is why the guard below is "is there a session at all"
      // rather than a finer reading of the status.
      const hasSession = sessionStorage.getUserId() !== null;

      if (rejectsSession && hasSession && !isBackground) {
        sessionStorage.clearSession();
        if (router.url !== LOGIN_ROUTE) {
          void router.navigate([LOGIN_ROUTE]);
        }
      }

      return throwError(() => error);
    }),
  );
};
