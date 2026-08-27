package org.pianoml.backend.exception;

import lombok.extern.slf4j.Slf4j;
import org.pianoml.backend.model.ErrorApiInfoError;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;


/**
 * The last advice consulted, and the only one that may answer an exception nobody
 * anticipated.
 *
 * <p>Ordered last deliberately. {@link #handleAll} matches {@code Exception}, and Spring
 * takes the first advice in order with any matching method rather than the most specific
 * handler — so wherever this class sorts first, it answers everything and no other advice
 * runs at all. Unordered, it was a coin flip decided by bean-discovery order, and it is
 * what turned the practice surface's 404s into 500s.
 */
@Slf4j
@Order(Ordered.LOWEST_PRECEDENCE)
@RestControllerAdvice
public class GlobalExceptionHandler {

  @ExceptionHandler(BadCredentialsException.class)
  public ResponseEntity<org.pianoml.backend.model.ErrorApiInfo> handleBadCredentialsException(Exception ex) {
    log.warn("{}", ex.getClass().getName());
    org.pianoml.backend.model.ErrorApiInfo errorApiInfo = makeFromException(ex);
    return new ResponseEntity<>(errorApiInfo, HttpStatus.FORBIDDEN);
  }

  /**
   * Anything unexpected.
   *
   * <p>The client is told that something failed and nothing else. This handler used to
   * serialise the exception class, its message and the full stack trace into the
   * response — which meant an ordinary constraint violation returned the failing SQL
   * statement, every column name in the table, and the internal package layout to
   * whoever made the request. The detail belongs in the log, where it already is.
   *
   * <p>A status the exception itself declares is honoured rather than flattened to 500.
   * The class ordering above should mean such an exception never reaches here — but this
   * handler's failure mode is silent and expensive, so it does not rely on that. It also
   * covers the exceptions no other advice claims: {@link EntityNotFoundException} carries
   * {@code @ResponseStatus(NOT_FOUND)} and was answered 500 regardless, which is the same
   * defect wearing different clothes.
   */
  @ExceptionHandler(Exception.class)
  public ResponseEntity<org.pianoml.backend.model.ErrorApiInfo> handleAll(Exception ex) {
    HttpStatusCode declared = declaredStatus(ex);
    if (declared != null) {
      log.warn("{} -> {}", ex.getClass().getSimpleName(), declared);
      return new ResponseEntity<>(opaqueError(clientMessage(ex, declared)), declared);
    }

    log.error("An unexpected error occurred", ex);
    return new ResponseEntity<>(
        opaqueError("Something went wrong. Please try again."),
        HttpStatus.INTERNAL_SERVER_ERROR);
  }

  /**
   * The status this exception was raised to produce, or null if it never named one.
   *
   * <p>Two ways of saying it: {@code ResponseStatusException} and anything else
   * implementing {@link ErrorResponse} carry the status as state, while a domain
   * exception declares it once on the class with {@code @ResponseStatus}.
   */
  private HttpStatusCode declaredStatus(Exception ex) {
    if (ex instanceof ErrorResponse error) {
      return error.getStatusCode();
    }
    ResponseStatus annotated =
        AnnotatedElementUtils.findMergedAnnotation(ex.getClass(), ResponseStatus.class);
    return annotated == null ? null : annotated.code();
  }

  /**
   * What to say about a failure whose status was deliberate.
   *
   * <p>A {@code ResponseStatusException}'s reason is written for whoever made the
   * request — "No score with id …" — so it is repeated. Anything else keeps the opaque
   * treatment: the status carries the meaning, and the exception's own message was
   * written for us, not for them.
   */
  private String clientMessage(Exception ex, HttpStatusCode status) {
    if (ex instanceof ResponseStatusException responseStatus && responseStatus.getReason() != null) {
      return responseStatus.getReason();
    }
    return status.is4xxClientError()
        ? "That request could not be completed."
        : "Something went wrong. Please try again.";
  }

  @ExceptionHandler(MusicBrainzException.class)
  public ResponseEntity<org.pianoml.backend.model.ErrorApiInfo> handleBrainz(Exception ex) {
    log.error("MusicBrainz lookup failed", ex);
    return new ResponseEntity<>(
        opaqueError("No matching release could be looked up."), HttpStatus.NOT_FOUND);
  }

  @ExceptionHandler(EntityAlreadyExistsException.class)
  public ResponseEntity<org.pianoml.backend.model.ErrorApiInfo> handleEntityExistsException(Exception ex) {
    log.warn("{}", ex.getClass().getName());
    org.pianoml.backend.model.ErrorApiInfo errorApiInfo = makeFromException(ex);
    return new ResponseEntity<>(errorApiInfo, HttpStatus.CONFLICT);
  }

  /** An error body carrying a safe message and nothing internal. */
  private org.pianoml.backend.model.ErrorApiInfo opaqueError(String message) {
    org.pianoml.backend.model.ErrorApiInfo errorApiInfo =
        new org.pianoml.backend.model.ErrorApiInfo();
    ErrorApiInfoError error = new ErrorApiInfoError();
    error.setMessage(message);
    errorApiInfo.setError(error);
    return errorApiInfo;
  }

  /**
   * Used only where the exception is one we raised deliberately and whose message is
   * written for the client (a duplicate account, a bad password). No stack trace is
   * attached — it must never reach a response.
   */
  private org.pianoml.backend.model.ErrorApiInfo makeFromException(Exception ex) {
    org.pianoml.backend.model.ErrorApiInfo errorApiInfo = new org.pianoml.backend.model.ErrorApiInfo();
    ErrorApiInfoError errorApiInfoError = new ErrorApiInfoError();
    errorApiInfoError.setMessage(ex.getMessage());
    errorApiInfoError.setName(ex.getClass().getName());
    errorApiInfo.setError(errorApiInfoError);
    return errorApiInfo;
  }
}
