package org.pianoml.backend.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/**
 * A caller tried to change or remove a score that is not theirs.
 *
 * <p>Carries its own status rather than leaving the decision to the caller. The previous
 * arrangement was a bare {@code RuntimeException} whose <em>message</em> was the
 * contract — the controller recovered the 403 with
 * {@code e.getMessage().contains("Unauthorized")}, which turned a rewording of the
 * message into a silent 500, and threw {@code NullPointerException} outright for any
 * runtime failure that happened to carry no message.
 *
 * @see org.pianoml.backend.exception.GlobalExceptionHandler#handleAll which reads
 *     {@code @ResponseStatus} off the exception, so every surface answers this the same
 *     way without a handler of its own
 */
@ResponseStatus(HttpStatus.FORBIDDEN)
public class ScoreAccessDeniedException extends RuntimeException {

  public ScoreAccessDeniedException(String message) {
    super(message);
  }
}
