package org.pianoml.backend.library;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.pianoml.backend.entity.Author;
import org.pianoml.backend.entity.Score;
import org.pianoml.backend.entity.User;
import org.pianoml.backend.repository.AuthorRepository;
import org.pianoml.backend.repository.ScoreRepository;
import org.pianoml.backend.repository.UserRepository;
import org.pianoml.backend.storage.ScoreStorageService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsResponse;
import software.amazon.awssdk.services.s3.model.DeletedObject;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.S3Object;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Deleting a score, end to end, against the real migrated schema.
 *
 * <p>Everything here was previously left behind. {@code ScoreService.deleteScore} removed
 * the score row and its play counts and nothing else, so a delete orphaned the OMR job in
 * {@code workload}, the video votes in {@code youtube_rank} — neither of which had a
 * foreign key at all until changeset 024 — and every object the score owned in the
 * bucket, because the only storage the old code knew about was one legacy zip guarded by
 * a {@code has_files} flag the current upload path sets to false.
 *
 * <p>Deliberately not {@code @Transactional}. Two of the three things under test only
 * happen at commit: the database cascades are enforced when the delete statement reaches
 * the database, and the storage purge is registered as an after-commit callback so that a
 * rollback can never leave a score alive with its artefacts destroyed. A test that rolled
 * back would observe neither and still pass.
 *
 * <p>Child rows are seeded with SQL rather than through JPA on purpose: the point is what
 * the <em>database</em> does when the parent goes, and no {@code Score} mapping declares
 * any of these as a relation — Hibernate does not know they exist.
 */
@SpringBootTest
@AutoConfigureMockMvc
class ScoreDeletionIntegrationTest {

  private static final String RAW_KEY_SUFFIX = "/original.pdf";

  @Autowired private MockMvc mockMvc;
  @Autowired private JdbcTemplate jdbc;
  @Autowired private DataSource dataSource;
  @Autowired private ScoreRepository scoreRepository;
  @Autowired private UserRepository userRepository;
  @Autowired private AuthorRepository authorRepository;

  /**
   * Stands in for MinIO. Also the reason the bucket is never touched by this suite: the
   * real bean is built from a dummy endpoint and would attempt a network call.
   */
  @MockitoBean private S3Client s3Client;

  private UUID scoreId;
  private UUID ownerId;
  private UUID otherUserId;
  private UUID authorId;

  private String rawKey;
  private String derivedDocumentKey;
  private String derivedLatestKey;

  /**
   * Whether the score row was still there, as seen from outside the deleting
   * transaction, at the moment the store was asked to delete its objects.
   */
  private Boolean scoreStillCommittedDuringPurge;

  @BeforeEach
  void seed() {
    Author author = new Author();
    author.setName("Erik Satie");
    author.setSortName("Satie, Erik");
    authorId = authorRepository.save(author).getId();

    ownerId = saveUser("owner-" + UUID.randomUUID() + "@pilearn.test", "USER");
    otherUserId = saveUser("other-" + UUID.randomUUID() + "@pilearn.test", "USER");

    Score score = new Score();
    score.setTitle("Gymnopédie No. 1");
    score.setOwner(userRepository.findById(ownerId).orElseThrow());
    score.setAuthor(author);
    score.setVersion(1);
    score.setHasFiles(false);
    scoreId = scoreRepository.save(score).getId();

    seedChildRows(scoreId, ownerId);

    rawKey = ScoreStorageService.rawKey(scoreId, ".pdf");
    derivedDocumentKey = ScoreStorageService.derivedKey(scoreId, 1, "document.json");
    derivedLatestKey = "derived/" + scoreId + "/latest.json";
    stubBucketHolding(rawKey, derivedDocumentKey, derivedLatestKey);
  }

  private UUID saveUser(String email, String roles) {
    User user = new User();
    user.setName(email);
    user.setEmail(email);
    user.setPassword("!TEST-ACCOUNT-NO-LOGIN!");
    user.setRoles(roles);
    return userRepository.save(user).getId();
  }

  /** One row in every table that references a score, none of them known to JPA. */
  private void seedChildRows(UUID score, UUID user) {
    jdbc.update(
        "INSERT INTO pianoml.workload (id, kind, created_at, scoreid, status) VALUES (?, ?, ?, ?, ?)",
        nextWorkloadId(), "KIND_OMR_PDF", LocalDateTime.now(), score, "COMPLETED");
    jdbc.update(
        "INSERT INTO pianoml.youtube_rank (score_id, video_id) VALUES (?, ?)", score, "dQw4w9WgXcQ");
    jdbc.update(
        "INSERT INTO pianoml.score_progress (id, score_id, user_id) VALUES (?, ?, ?)",
        UUID.randomUUID(), score, user);
    jdbc.update(
        "INSERT INTO pianoml.user_play_count (user_id, score_id, count, updated_on)"
            + " VALUES (?, ?, ?, CURRENT_DATE)",
        user, score, 3L);
  }

  private int nextWorkloadId() {
    Integer max = jdbc.queryForObject("SELECT COALESCE(MAX(id), 0) FROM pianoml.workload", Integer.class);
    return (max == null ? 0 : max) + 1;
  }

  /** Make the mocked store report exactly these objects under the score's prefixes. */
  private void stubBucketHolding(String... keys) {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class)))
        .thenAnswer(
            call -> {
              String prefix = call.<ListObjectsV2Request>getArgument(0).prefix();
              List<S3Object> matching =
                  List.of(keys).stream()
                      .filter(key -> key.startsWith(prefix))
                      .map(key -> S3Object.builder().key(key).build())
                      .toList();
              return ListObjectsV2Response.builder().contents(matching).isTruncated(false).build();
            });

    when(s3Client.deleteObjects(any(DeleteObjectsRequest.class)))
        .thenAnswer(
            call -> {
              scoreStillCommittedDuringPurge = scoreVisibleOnAnotherConnection();
              DeleteObjectsRequest request = call.getArgument(0);
              return DeleteObjectsResponse.builder()
                  .deleted(
                      request.delete().objects().stream()
                          .map(object -> DeletedObject.builder().key(object.key()).build())
                          .toList())
                  .build();
            });
  }

  /**
   * Is the score row still there according to a connection that is not the deleting one?
   *
   * <p>Taken straight from the pool rather than through {@code JdbcTemplate}, which would
   * join the deleting transaction and answer about uncommitted state. An independent
   * connection reads committed data only, so this answers the question that matters: has
   * the deletion actually landed?
   */
  private boolean scoreVisibleOnAnotherConnection() throws Exception {
    try (Connection connection = dataSource.getConnection();
        PreparedStatement statement =
            connection.prepareStatement("SELECT COUNT(*) FROM pianoml.score WHERE id = ?")) {
      statement.setObject(1, scoreId);
      try (ResultSet rows = statement.executeQuery()) {
        rows.next();
        return rows.getInt(1) > 0;
      }
    }
  }

  @AfterEach
  void clean() {
    jdbc.update("DELETE FROM pianoml.user_play_count WHERE score_id = ?", scoreId);
    jdbc.update("DELETE FROM pianoml.score WHERE id = ?", scoreId);
    userRepository.deleteById(ownerId);
    userRepository.deleteById(otherUserId);
    authorRepository.deleteById(authorId);
  }

  private int rowsFor(String table, String column) {
    Integer count =
        jdbc.queryForObject(
            "SELECT COUNT(*) FROM pianoml." + table + " WHERE " + column + " = ?",
            Integer.class,
            scoreId);
    return count == null ? 0 : count;
  }

  private List<String> keysDeleted() {
    org.mockito.ArgumentCaptor<DeleteObjectsRequest> captor =
        org.mockito.ArgumentCaptor.forClass(DeleteObjectsRequest.class);
    verify(s3Client, org.mockito.Mockito.atLeastOnce()).deleteObjects(captor.capture());
    return captor.getAllValues().stream()
        .flatMap(request -> request.delete().objects().stream())
        .map(ObjectIdentifier::key)
        .toList();
  }

  @Test
  @DisplayName("the owner deleting a score gets 204 and the score is gone")
  void ownerCanDelete() throws Exception {
    mockMvc
        .perform(delete("/api/v1/scores/{id}", scoreId).with(user(ownerId.toString())))
        .andExpect(status().isNoContent());

    assertThat(scoreRepository.findById(scoreId)).isEmpty();
  }

  /**
   * The four tables that reference a score, all of them now cleaned up by the database.
   *
   * <p>{@code workload} and {@code youtube_rank} survived every previous delete — they
   * had no foreign key to cascade through until changeset 024, and nothing in the service
   * deleted them by hand. {@code user_play_count} had the opposite problem: a foreign key
   * with no delete rule, which made deleting a played score fail until the service
   * removed the counts itself. Changeset 026 gave it a cascade, and the service no longer
   * special-cases it — so this assertion is now the only thing checking that.
   */
  @Test
  @DisplayName("every row referencing the score goes with it")
  void childRowsArepurged() throws Exception {
    assertThat(rowsFor("workload", "scoreid")).isEqualTo(1);
    assertThat(rowsFor("youtube_rank", "score_id")).isEqualTo(1);
    assertThat(rowsFor("score_progress", "score_id")).isEqualTo(1);
    assertThat(rowsFor("user_play_count", "score_id")).isEqualTo(1);

    mockMvc
        .perform(delete("/api/v1/scores/{id}", scoreId).with(user(ownerId.toString())))
        .andExpect(status().isNoContent());

    assertThat(rowsFor("workload", "scoreid")).as("workload cascade").isZero();
    assertThat(rowsFor("youtube_rank", "score_id")).as("youtube_rank cascade").isZero();
    assertThat(rowsFor("score_progress", "score_id")).as("score_progress cascade").isZero();
    assertThat(rowsFor("user_play_count", "score_id")).as("user_play_count cascade").isZero();
  }

  @Test
  @DisplayName("the score's stored objects are deleted from the bucket")
  void storedObjectsArePurged() throws Exception {
    mockMvc
        .perform(delete("/api/v1/scores/{id}", scoreId).with(user(ownerId.toString())))
        .andExpect(status().isNoContent());

    assertThat(keysDeleted())
        .containsExactlyInAnyOrder(rawKey, derivedDocumentKey, derivedLatestKey);
  }

  /**
   * The purge runs after the transaction commits, not inside it.
   *
   * <p>Not a detail. Deleting objects is not transactional, so a purge inside the
   * transaction that then failed to commit would leave the score in the learner's library
   * with its artefacts destroyed — visible, permanent, and unplayable. Ordering it after
   * the commit trades that for a leaked object on a row that is definitely gone.
   *
   * <p>Worth asserting directly because the observable outcome is identical either way:
   * every other test here would pass just as well with the purge inline, and
   * {@code ScoreService} has a fallback that does exactly that when no transaction is
   * running. What distinguishes them is whether the deletion is already durable when the
   * objects go — which is the guarantee, and the only thing worth pinning.
   *
   * <p>Not asserted with {@code isActualTransactionActive()}: Spring triggers
   * after-commit callbacks before it clears that flag, so it reads true in both orders
   * and would pass against the very arrangement this test exists to rule out.
   */
  @Test
  @DisplayName("stored objects are purged after the commit, not inside the transaction")
  void purgeHappensAfterCommit() throws Exception {
    mockMvc
        .perform(delete("/api/v1/scores/{id}", scoreId).with(user(ownerId.toString())))
        .andExpect(status().isNoContent());

    assertThat(scoreStillCommittedDuringPurge)
        .as("objects were deleted while the score row was still committed in the database")
        .isFalse();
  }

  @Test
  @DisplayName("a stranger gets 403 and nothing is deleted")
  void strangerIsRefused() throws Exception {
    mockMvc
        .perform(delete("/api/v1/scores/{id}", scoreId).with(user(otherUserId.toString())))
        .andExpect(status().isForbidden());

    assertThat(scoreRepository.findById(scoreId)).isPresent();
    assertThat(rowsFor("workload", "scoreid")).isEqualTo(1);
    verify(s3Client, never()).deleteObjects(any(DeleteObjectsRequest.class));
  }

  @Test
  @DisplayName("an admin may delete someone else's score")
  void adminCanDelete() throws Exception {
    UUID adminId = saveUser("admin-" + UUID.randomUUID() + "@pilearn.test", "USER,ADMIN");
    try {
      mockMvc
          .perform(delete("/api/v1/scores/{id}", scoreId).with(user(adminId.toString())))
          .andExpect(status().isNoContent());

      assertThat(scoreRepository.findById(scoreId)).isEmpty();
    } finally {
      userRepository.deleteById(adminId);
    }
  }

  @Test
  @DisplayName("an unknown score is 404, not 500")
  void unknownScoreIsNotFound() throws Exception {
    mockMvc
        .perform(delete("/api/v1/scores/{id}", UUID.randomUUID()).with(user(ownerId.toString())))
        .andExpect(status().isNotFound());
  }

  /**
   * DELETE is not in {@code SecurityConfig}'s permit list, unlike the reads and the
   * progress write on this same controller. A guest's upload is owned by the shared
   * sentinel account from changeset 022, so a session id is not enough to authorise
   * destroying it.
   */
  @Test
  @DisplayName("an anonymous caller cannot delete anything")
  void anonymousIsRefused() throws Exception {
    mockMvc.perform(delete("/api/v1/scores/{id}", scoreId)).andExpect(status().isForbidden());

    assertThat(scoreRepository.findById(scoreId)).isPresent();
  }
}
