package org.pianoml.backend.controller;

import org.pianoml.backend.exception.UserAlreadyExistsException;
import org.pianoml.backend.exception.UserNotLoggedInException;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

/**
 * Exceptions whose status is already decided — by the code that raised them, or by the
 * framework.
 *
 * <p>Ordered ahead of {@link org.pianoml.backend.exception.GlobalExceptionHandler}, and
 * the order is the point. Spring does not pick the most specific handler across advices:
 * it takes the first advice, in this order, with any method matching the exception, and
 * that advice's {@code @ExceptionHandler(Exception.class)} matches everything. Whichever
 * of the two sorted first therefore answered every exception in the application, and with
 * neither annotated the winner was whatever order component scanning happened to register
 * the beans in — stable on one machine, free to flip in a jar or on another JDK.
 *
 * <p>Losing that race turned every deliberate {@code ResponseStatusException} into an
 * opaque 500, the 404s the practice surface depends on among them. Inheriting from
 * {@link ResponseEntityExceptionHandler} is what answers those: it handles
 * {@code ErrorResponseException}, which {@code ResponseStatusException} extends, and
 * replies with the status the caller asked for.
 */
@Order(Ordered.HIGHEST_PRECEDENCE)
@ControllerAdvice
public class RestExceptionHandler extends ResponseEntityExceptionHandler {

  @ExceptionHandler({UserAlreadyExistsException.class})
  public ResponseEntity<Object> handleUserAlreadyExists(
    Exception ex, WebRequest request) {
    return new ResponseEntity<Object>(
      ex.getMessage(), new HttpHeaders(), HttpStatus.CONFLICT);
  }


  @ExceptionHandler({UserNotLoggedInException.class})
  public ResponseEntity<Object> handleUserNotLoggedIn(
    Exception ex, WebRequest request) {
    return new ResponseEntity<Object>(
      ex.getMessage(), new HttpHeaders(), HttpStatus.FORBIDDEN);
  }


}
