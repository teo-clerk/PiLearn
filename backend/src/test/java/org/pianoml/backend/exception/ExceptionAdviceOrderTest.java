package org.pianoml.backend.exception;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.pianoml.backend.controller.RestExceptionHandler;
import org.pianoml.backend.document.ScoreDocumentService;
import org.pianoml.backend.ingestion.ScoreIngestionService;
import org.pianoml.backend.ingestion.ScoreStatusController;
import org.pianoml.backend.omr.OmrWorkerClient;
import org.pianoml.backend.repository.ScoreRepository;
import org.pianoml.backend.storage.ScoreStorageService;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.OrderUtils;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Which advice answers an exception, and why the answer must not depend on discovery
 * order.
 *
 * <p>{@link GlobalExceptionHandler} declares {@code @ExceptionHandler(Exception.class)}.
 * Across advices Spring does not pick the most specific handler — it takes the first
 * advice, in {@code @Order} order, that has any method matching the exception. A
 * catch-all therefore swallows every other advice's work whenever it happens to sort
 * first, and with neither advice ordered the winner was decided by the order component
 * scanning happened to register the beans: stable on one machine, and free to flip in a
 * jar, on another JDK, or on another filesystem.
 *
 * <p>What it swallowed was the 404. Every not-found in {@link ScoreStatusController} is a
 * {@code ResponseStatusException}, which the framework's own
 * {@code ResponseEntityExceptionHandler} — the base class of {@link RestExceptionHandler}
 * — answers with the status the controller asked for. Lose the race and that becomes an
 * opaque 500. The practice surface reads exactly this status: on 404 it raises
 * {@code ScoreNotFoundError}, drops the dead row from the learner's library and returns
 * them to it, and on anything else it deliberately deletes nothing. A 500 in place of a
 * 404 leaves the learner clicking a score that cannot load, from a library that keeps
 * offering it.
 *
 * <p>So the property under test is not "these classes are annotated". It is that the
 * status survives <em>either</em> registration order.
 */
class ExceptionAdviceOrderTest {

  private static final UUID UNKNOWN = UUID.fromString("00000000-dead-4000-8000-000000000000");

  private final ScoreRepository scoreRepository = mock(ScoreRepository.class);

  /**
   * The status endpoints, wired to a repository that knows no scores.
   *
   * @param adviceFirst the advice registered first, to stand in for the bean-discovery
   *     order that used to decide this
   */
  private MockMvc surfaceWithAdviceOrder(Object... advice) {
    when(scoreRepository.findById(any())).thenReturn(Optional.empty());

    ScoreStatusController controller = new ScoreStatusController(
        scoreRepository,
        mock(ScoreDocumentService.class),
        mock(ScoreStorageService.class),
        mock(OmrWorkerClient.class),
        mock(ScoreIngestionService.class));

    return MockMvcBuilders.standaloneSetup(controller)
        .setControllerAdvice(advice)
        .build();
  }

  @Test
  @DisplayName("an unknown score is 404 when the catch-all advice is registered last")
  void unknownScoreIsNotFound_catchAllLast() throws Exception {
    surfaceWithAdviceOrder(new RestExceptionHandler(), new GlobalExceptionHandler())
        .perform(get("/api/v1/scores/{id}/status", UNKNOWN))
        .andExpect(status().isNotFound());
  }

  /**
   * The order that used to return 500. Nothing in the source pinned it either way, so
   * this is the case a build on a different machine was free to produce.
   */
  @Test
  @DisplayName("an unknown score is 404 even when the catch-all advice is registered first")
  void unknownScoreIsNotFound_catchAllFirst() throws Exception {
    surfaceWithAdviceOrder(new GlobalExceptionHandler(), new RestExceptionHandler())
        .perform(get("/api/v1/scores/{id}/status", UNKNOWN))
        .andExpect(status().isNotFound());
  }

  /**
   * The other three read endpoints raise the same exception from their own not-found
   * paths, and the client evicts on all of them.
   */
  @Test
  @DisplayName("every read endpoint reports an unknown score as 404, in either advice order")
  void everyReadEndpointIsNotFound() throws Exception {
    String[] paths = {"status", "document", "document/index", "musicxml"};

    for (String path : paths) {
      surfaceWithAdviceOrder(new RestExceptionHandler(), new GlobalExceptionHandler())
          .perform(get("/api/v1/scores/{id}/" + path, UNKNOWN))
          .andExpect(status().isNotFound());
      surfaceWithAdviceOrder(new GlobalExceptionHandler(), new RestExceptionHandler())
          .perform(get("/api/v1/scores/{id}/" + path, UNKNOWN))
          .andExpect(status().isNotFound());
    }
  }

  /**
   * The catch-all still catches. Its job — never letting an unexpected failure reach the
   * client as a stack trace — is unchanged; it simply no longer outranks the advices that
   * know what their exception means.
   */
  @Test
  @DisplayName("an unexpected failure is still an opaque 500")
  void unexpectedFailureIsStillServerError() throws Exception {
    when(scoreRepository.findById(any())).thenThrow(new IllegalStateException("pool exhausted"));

    ScoreStatusController controller = new ScoreStatusController(
        scoreRepository,
        mock(ScoreDocumentService.class),
        mock(ScoreStorageService.class),
        mock(OmrWorkerClient.class),
        mock(ScoreIngestionService.class));

    MockMvcBuilders.standaloneSetup(controller)
        .setControllerAdvice(new RestExceptionHandler(), new GlobalExceptionHandler())
        .build()
        .perform(get("/api/v1/scores/{id}/status", UNKNOWN))
        .andExpect(status().isInternalServerError());
  }

  /**
   * The catch-all no longer flattens a status the exception declared.
   *
   * <p>Ordering alone does not cover this one: {@link EntityNotFoundException} carries
   * {@code @ResponseStatus(NOT_FOUND)} and no other advice claims it, so it reaches the
   * catch-all whatever the order, and was answered 500 — the annotation silently
   * defeated. The handler that must never leak detail is also the handler most able to
   * lose meaning, so it reads the status the exception named.
   */
  @Test
  @DisplayName("the catch-all honours a status the exception declared with @ResponseStatus")
  void catchAllHonoursDeclaredStatus() {
    ResponseEntity<?> response =
        new GlobalExceptionHandler().handleAll(new EntityNotFoundException("Workload not found"));

    assertThat(response.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
  }

  @Test
  @DisplayName("the catch-all still answers an undeclared failure with 500")
  void catchAllStillDefaultsToServerError() {
    ResponseEntity<?> response =
        new GlobalExceptionHandler().handleAll(new IllegalStateException("pool exhausted"));

    assertThat(response.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
  }

  /**
   * The ordering itself, stated as a fact about the classes rather than a behaviour.
   *
   * <p>Behavioural tests above prove today's wiring; this one names the invariant, so
   * that removing an {@code @Order} fails here with the reason attached rather than
   * somewhere downstream months later.
   */
  @Test
  @DisplayName("the catch-all advice sorts after every advice that handles a specific exception")
  void catchAllSortsLast() {
    int catchAll = OrderUtils.getOrder(GlobalExceptionHandler.class, Ordered.LOWEST_PRECEDENCE);
    int specific = OrderUtils.getOrder(RestExceptionHandler.class, Ordered.LOWEST_PRECEDENCE);

    assertThat(specific)
        .as("RestExceptionHandler must be consulted before the Exception.class catch-all")
        .isLessThan(catchAll);
  }
}
