package org.pianoml.backend.entity;

import jakarta.persistence.*;
import lombok.Data;

import java.util.UUID;

@Entity
@Table(name = "genre", schema = "pianoml")
@Data
public class Genre {

  /**
   * Internal, generated here — never supplied by MusicBrainz, and different in every
   * database. This is what {@code score.genre_id} and {@code genre_tree.genre_id} hold.
   */
  @Id
  @GeneratedValue(strategy = GenerationType.UUID)
  private UUID id;

  /**
   * The MusicBrainz id, when this genre came from there. Stable across databases, which
   * is what makes it the useful key for anything imported — and is why {@code genre_tree}
   * was long assumed to be keyed on it. It is not.
   *
   * <p>Nullable, matching the column changeset 001 actually creates. The annotation said
   * {@code nullable = false} while the database said otherwise; since Hibernate runs with
   * {@code ddl-auto=none} the declaration generated no DDL and enforced nothing, so the
   * mismatch was invisible — a genre saved without an mbid persists cleanly today and
   * would have to keep doing so.
   */
  @Column
  private UUID mbid;

  @Column(nullable = false)
  private String name;

  @Column(name = "slug", length = 255, unique = true)
  private String slug;

  @Column(columnDefinition = "text")
  private String description;

}
