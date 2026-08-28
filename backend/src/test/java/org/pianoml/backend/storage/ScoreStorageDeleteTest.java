package org.pianoml.backend.storage;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsResponse;
import software.amazon.awssdk.services.s3.model.DeletedObject;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.S3Error;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.S3Object;

import java.util.Arrays;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * What {@link ScoreStorageService#deleteAllForScore} removes, and what it must not.
 *
 * <p>The method exists because deleting a score used to leave every object it owned
 * behind. The old delete removed one legacy zip, and only when {@code hasFiles} was
 * true — a flag the upload path sets to false — so a score ingested by the current
 * pipeline had its row deleted and its {@code raw/} original and every {@code derived/}
 * revision orphaned in the bucket with nothing left pointing at them.
 *
 * <p>Listing rather than computing keys is the part worth pinning down: the revision
 * count is unbounded and the file names inside a revision change with the pipeline, so a
 * test that only proved "some keys were deleted" would not catch a version that missed a
 * revision. Hence the assertions on the prefixes listed and the exact keys deleted.
 */
@ExtendWith(MockitoExtension.class)
class ScoreStorageDeleteTest {

  private static final String BUCKET = "pilearn-media";
  private static final UUID SCORE = UUID.fromString("11111111-2222-4333-8444-555555555555");

  @Mock private S3Client s3Client;

  private ScoreStorageService storage() {
    return new ScoreStorageService(s3Client, BUCKET);
  }

  private static ListObjectsV2Response page(boolean truncated, String nextToken, String... keys) {
    return ListObjectsV2Response.builder()
        .contents(Arrays.stream(keys).map(k -> S3Object.builder().key(k).build()).toList())
        .isTruncated(truncated)
        .nextContinuationToken(nextToken)
        .build();
  }

  private static DeleteObjectsResponse deletedAll(DeleteObjectsRequest request) {
    return DeleteObjectsResponse.builder()
        .deleted(
            request.delete().objects().stream()
                .map(o -> DeletedObject.builder().key(o.key()).build())
                .toList())
        .build();
  }

  private void stubDeleteEchoesRequest() {
    when(s3Client.deleteObjects(any(DeleteObjectsRequest.class)))
        .thenAnswer(call -> deletedAll(call.getArgument(0)));
  }

  private List<String> deletedKeys() {
    ArgumentCaptor<DeleteObjectsRequest> captor =
        ArgumentCaptor.forClass(DeleteObjectsRequest.class);
    verify(s3Client, org.mockito.Mockito.atLeastOnce()).deleteObjects(captor.capture());
    return captor.getAllValues().stream()
        .flatMap(request -> request.delete().objects().stream())
        .map(ObjectIdentifier::key)
        .toList();
  }

  private List<String> listedPrefixes() {
    ArgumentCaptor<ListObjectsV2Request> captor =
        ArgumentCaptor.forClass(ListObjectsV2Request.class);
    verify(s3Client, org.mockito.Mockito.atLeastOnce()).listObjectsV2(captor.capture());
    return captor.getAllValues().stream().map(ListObjectsV2Request::prefix).toList();
  }

  @Test
  @DisplayName("removes the original and every derived revision, including latest.json")
  void deletesEverythingTheScoreOwns() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class)))
        .thenReturn(page(false, null, "raw/" + SCORE + "/original.pdf"))
        .thenReturn(
            page(
                false,
                null,
                "derived/" + SCORE + "/1/document.json",
                "derived/" + SCORE + "/1/score.musicxml",
                "derived/" + SCORE + "/2/document.json",
                "derived/" + SCORE + "/latest.json"));
    stubDeleteEchoesRequest();

    int deleted = storage().deleteAllForScore(SCORE);

    assertThat(deleted).isEqualTo(5);
    assertThat(deletedKeys())
        .containsExactlyInAnyOrder(
            "raw/" + SCORE + "/original.pdf",
            "derived/" + SCORE + "/1/document.json",
            "derived/" + SCORE + "/1/score.musicxml",
            "derived/" + SCORE + "/2/document.json",
            "derived/" + SCORE + "/latest.json");
  }

  /**
   * Both prefixes carry the trailing slash. Without it {@code raw/{id}} would also match
   * a sibling key that merely starts with the same characters — impossible for a
   * fixed-length UUID today, and exactly the kind of thing that stops being impossible
   * when the key layout is next changed.
   */
  @Test
  @DisplayName("lists exactly the two prefixes the score owns")
  void listsOnlyItsOwnPrefixes() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class))).thenReturn(page(false, null));

    storage().deleteAllForScore(SCORE);

    assertThat(listedPrefixes())
        .containsExactly("raw/" + SCORE + "/", "derived/" + SCORE + "/");
    verify(s3Client, never()).deleteObjects(any(DeleteObjectsRequest.class));
  }

  @Test
  @DisplayName("a score with nothing stored is not an error")
  void emptyIsFine() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class))).thenReturn(page(false, null));

    assertThat(storage().deleteAllForScore(SCORE)).isZero();
  }

  /**
   * A score re-ingested often enough to exceed one listing page must not keep the
   * revisions that fell onto page two.
   */
  @Test
  @DisplayName("follows the continuation token to the end of a truncated listing")
  void followsPagination() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class)))
        .thenReturn(page(true, "token-1", "raw/" + SCORE + "/original.pdf"))
        .thenReturn(page(false, null, "raw/" + SCORE + "/original.mxl"))
        .thenReturn(page(false, null, "derived/" + SCORE + "/1/document.json"));
    stubDeleteEchoesRequest();

    assertThat(storage().deleteAllForScore(SCORE)).isEqualTo(3);

    ArgumentCaptor<ListObjectsV2Request> captor =
        ArgumentCaptor.forClass(ListObjectsV2Request.class);
    verify(s3Client, times(3)).listObjectsV2(captor.capture());
    assertThat(captor.getAllValues().get(1).continuationToken()).isEqualTo("token-1");
    assertThat(captor.getAllValues().get(2).continuationToken()).isNull();
  }

  /**
   * S3 reports a partial failure in the response body rather than by throwing. Counting
   * the request instead of the response would report a clean sweep over objects that are
   * still there.
   */
  @Test
  @DisplayName("counts what was actually deleted, not what was asked for")
  void partialFailureIsNotReportedAsSuccess() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class)))
        .thenReturn(page(false, null, "raw/" + SCORE + "/original.pdf"))
        .thenReturn(page(false, null, "derived/" + SCORE + "/1/document.json"));
    when(s3Client.deleteObjects(any(DeleteObjectsRequest.class)))
        .thenAnswer(call -> deletedAll(call.getArgument(0)))
        .thenReturn(
            DeleteObjectsResponse.builder()
                .errors(
                    S3Error.builder()
                        .key("derived/" + SCORE + "/1/document.json")
                        .code("AccessDenied")
                        .message("access denied")
                        .build())
                .build());

    assertThat(storage().deleteAllForScore(SCORE)).isEqualTo(1);
  }

  /**
   * A store that cannot be listed has not been emptied, and saying otherwise would let
   * the caller log a successful purge over objects that are all still present. The
   * caller decides what to do about it — {@code ScoreService} logs and lets the already
   * committed deletion stand.
   */
  @Test
  @DisplayName("a listing failure is surfaced, not swallowed")
  void listingFailureIsSurfaced() {
    when(s3Client.listObjectsV2(any(ListObjectsV2Request.class)))
        .thenThrow(S3Exception.builder().message("bucket unreachable").build());

    ScoreStorageService storage = storage();
    assertThatThrownBy(() -> storage.deleteAllForScore(SCORE))
        .isInstanceOf(ScoreStorageException.class)
        .hasMessageContaining("raw/" + SCORE + "/");
  }
}
