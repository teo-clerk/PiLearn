package org.pianoml.backend.storage;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.Delete;
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsResponse;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;

import java.io.IOException;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Object storage for score artefacts, using the layout in DATA_PIPELINE.md §3.
 *
 * <pre>
 *   raw/{scoreId}/original.{ext}                    immutable, never overwritten
 *   derived/{scoreId}/{revision}/score.musicxml
 *   derived/{scoreId}/{revision}/score.mid
 *   derived/{scoreId}/{revision}/document.json
 * </pre>
 *
 * <p>Raw and derived are separate prefixes on purpose. The legacy pipeline wrote its
 * result back to the same key it read the upload from, so ingesting a PDF destroyed the
 * PDF — the one artefact that cannot be regenerated. {@link #putRaw} refuses to
 * overwrite, so that cannot regress.
 *
 * <p>This is deliberately not {@code ScoreService.makeBucketKeyFromScore}, which derives
 * its key from owner + mbid + version. A freshly uploaded file has no mbid and no
 * meaningful version yet, and the score id alone is a complete identifier.
 */
@Service
@Slf4j
public class ScoreStorageService {

  /** The ceiling S3 puts on one {@code DeleteObjects} request. */
  private static final int DELETE_BATCH_SIZE = 1000;

  private final S3Client s3Client;
  private final String bucketName;

  @Autowired
  public ScoreStorageService(
      S3Client s3Client, @Value("${aws.s3.bucket-name:pilearn-media}") String bucketName) {
    this.s3Client = s3Client;
    this.bucketName = bucketName;
  }

  public static String rawKey(UUID scoreId, String extension) {
    return "raw/" + scoreId + "/original" + normaliseExtension(extension);
  }

  public static String derivedKey(UUID scoreId, int revision, String name) {
    return "derived/" + scoreId + "/" + revision + "/" + name;
  }

  private static String normaliseExtension(String extension) {
    if (extension == null || extension.isBlank()) {
      return "";
    }
    return extension.startsWith(".") ? extension : "." + extension;
  }

  /**
   * Store an uploaded file.
   *
   * @throws ScoreStorageException if an object already exists at that key — the original
   *     upload is immutable, and a re-ingestion writes a new derived revision instead.
   */
  public String putRaw(UUID scoreId, String extension, byte[] content, String contentType) {
    String key = rawKey(scoreId, extension);

    if (exists(key)) {
      throw new ScoreStorageException(
          "refusing to overwrite the immutable original at " + key
              + "; re-ingestion writes a new derived revision, never a new raw object");
    }

    try {
      s3Client.putObject(
          PutObjectRequest.builder()
              .bucket(bucketName)
              .key(key)
              .contentType(contentType == null ? "application/octet-stream" : contentType)
              .build(),
          RequestBody.fromBytes(content));
    } catch (S3Exception e) {
      throw new ScoreStorageException("could not store the upload at " + key, e);
    }

    log.info("stored raw upload for score {} ({} bytes) at {}", scoreId, content.length, key);
    return key;
  }

  /**
   * Copy a derived artefact from one score to another, at the same revision.
   *
   * <p>Exists for deduplicated ingestion. The worker keys jobs on file content, so a
   * second upload of the same PDF reuses the finished job and its artefacts, which are
   * stored under the FIRST submitter's score id. Without this copy the new score has a
   * document and an alignment index but no engraving source, and the practice surface
   * renders an empty stave.
   *
   * <p>Copying rather than pointing at the original: the two scores are independent
   * from here on, and either may be deleted without breaking the other.
   *
   * @return true when the artefact was copied or was already present at the target
   */
  public boolean copyDerived(UUID fromScoreId, UUID toScoreId, int revision, String name) {
    if (fromScoreId.equals(toScoreId)) {
      return true;
    }
    String targetKey = derivedKey(toScoreId, revision, name);
    if (exists(targetKey)) {
      return true;
    }

    Optional<byte[]> source = getDerived(fromScoreId, revision, name);
    if (source.isEmpty()) {
      log.warn("nothing to copy at {}", derivedKey(fromScoreId, revision, name));
      return false;
    }

    try {
      s3Client.putObject(
          PutObjectRequest.builder()
              .bucket(bucketName)
              .key(targetKey)
              .contentType(contentTypeFor(name))
              .build(),
          RequestBody.fromBytes(source.get()));
    } catch (S3Exception e) {
      throw new ScoreStorageException("could not copy to " + targetKey, e);
    }

    log.info("copied {} to {}", derivedKey(fromScoreId, revision, name), targetKey);
    return true;
  }

  private String contentTypeFor(String name) {
    if (name.endsWith(".musicxml") || name.endsWith(".xml")) {
      return "application/vnd.recordare.musicxml+xml";
    }
    if (name.endsWith(".json")) {
      return "application/json";
    }
    if (name.endsWith(".mid") || name.endsWith(".midi")) {
      return "audio/midi";
    }
    return "application/octet-stream";
  }

  /** Read a derived artefact. Empty when it has not been produced yet. */
  public Optional<byte[]> getDerived(UUID scoreId, int revision, String name) {
    String key = derivedKey(scoreId, revision, name);
    try {
      return Optional.of(
          s3Client
              .getObject(GetObjectRequest.builder().bucket(bucketName).key(key).build())
              .readAllBytes());
    } catch (NoSuchKeyException e) {
      return Optional.empty();
    } catch (S3Exception e) {
      // A missing object is an ordinary outcome; anything else is worth surfacing.
      if (e.statusCode() == 404) {
        return Optional.empty();
      }
      throw new ScoreStorageException("could not read " + key, e);
    } catch (IOException e) {
      throw new ScoreStorageException("could not read " + key, e);
    }
  }

  public boolean exists(String key) {
    try {
      s3Client.headObject(HeadObjectRequest.builder().bucket(bucketName).key(key).build());
      return true;
    } catch (NoSuchKeyException e) {
      return false;
    } catch (S3Exception e) {
      return false;
    }
  }

  /**
   * Remove every object belonging to a score: the immutable original and every derived
   * revision, including the {@code latest.json} pointer that sits outside them.
   *
   * <p>Listed rather than computed. The number of derived revisions is unbounded — each
   * re-ingestion writes another — and the file names inside one differ by pipeline
   * version, so the only reliable enumeration of what a score owns is the two prefixes
   * it owns. Both are keyed on the score id alone, which is what makes that safe: no
   * other score can have an object underneath them.
   *
   * <p>Does not touch the legacy {@code scores/{owner}/{mbid}/{version}.zip} key, which
   * is derived from owner and version rather than the score id and belongs to
   * {@link org.pianoml.backend.service.ScoreService}.
   *
   * @return how many objects were deleted
   * @throws ScoreStorageException if the store could not be listed or the delete was
   *     rejected — the caller decides whether that should stop what it was doing
   */
  public int deleteAllForScore(UUID scoreId) {
    int deleted =
        deletePrefix("raw/" + scoreId + "/") + deletePrefix("derived/" + scoreId + "/");
    log.info("deleted {} stored object(s) for score {}", deleted, scoreId);
    return deleted;
  }

  /**
   * Delete every object under one prefix, a page at a time.
   *
   * <p>{@code maxKeys} matches the 1000-key ceiling on {@code DeleteObjects}, so each
   * listing page is exactly one delete request and no batching is needed on top.
   */
  private int deletePrefix(String prefix) {
    int deleted = 0;
    String continuationToken = null;

    do {
      ListObjectsV2Response page;
      try {
        page =
            s3Client.listObjectsV2(
                ListObjectsV2Request.builder()
                    .bucket(bucketName)
                    .prefix(prefix)
                    .continuationToken(continuationToken)
                    .maxKeys(DELETE_BATCH_SIZE)
                    .build());
      } catch (S3Exception e) {
        throw new ScoreStorageException("could not list " + prefix, e);
      }

      List<ObjectIdentifier> keys =
          page.contents().stream()
              .map(object -> ObjectIdentifier.builder().key(object.key()).build())
              .toList();
      if (!keys.isEmpty()) {
        deleted += deleteBatch(keys);
      }

      continuationToken =
          Boolean.TRUE.equals(page.isTruncated()) ? page.nextContinuationToken() : null;
    } while (continuationToken != null);

    return deleted;
  }

  private int deleteBatch(List<ObjectIdentifier> keys) {
    DeleteObjectsResponse response;
    try {
      response =
          s3Client.deleteObjects(
              DeleteObjectsRequest.builder()
                  .bucket(bucketName)
                  .delete(Delete.builder().objects(keys).build())
                  .build());
    } catch (S3Exception e) {
      throw new ScoreStorageException("could not delete " + keys.size() + " object(s)", e);
    }

    // A partial failure is reported in the body, not as an exception. Deleting the rest
    // is still the right outcome; what must not happen is reporting a clean sweep.
    response
        .errors()
        .forEach(error -> log.warn("could not delete {}: {}", error.key(), error.message()));

    return response.deleted().size();
  }
}
