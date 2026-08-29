package org.pianoml.backend.entity;

import jakarta.persistence.*;
import lombok.Data;

import java.util.UUID;

/**
 * The genre hierarchy: one row per genre, pointing at its parent.
 *
 * <p><b>genre_id holds {@link Genre#getId()}, not a MusicBrainz id.</b> Every comment in
 * this class and its DTO used to say the opposite, while every query said otherwise —
 * {@code ScoreRepositoryImpl} joins {@code genre_tree.genre_id = score.genre_id} (a
 * foreign key to {@code genre.id}) and resolves names with {@code findByIdIn}. The two
 * are easy to confuse because both are UUIDs, so nothing ever failed loudly; the SQL is
 * what the code actually does, and these comments now agree with it.
 *
 * <p>Nothing enforces it. There is no foreign key from {@code genre_tree.genre_id} to
 * {@code genre.id} (changeset 012 creates the table standalone, 014 adds only the
 * self-reference on {@code parent_id}), so a row referring to no genre is accepted and
 * simply never matches. The joins are all LEFT JOINs with a COALESCE fallback to
 * {@code score.genre_id}, which means a mismatched tree does not break browsing — it
 * silently flattens the hierarchy instead. Worth knowing before trusting a green test.
 */
@Entity
@Table(name = "genre_tree", schema = "pianoml")
@Data
public class GenreTree {

  /** A {@code genre.id}. Assigned by the caller — there is no generator here. */
  @Id
  @Column(name = "genre_id", nullable = false)
  private UUID id;

  @ManyToOne(fetch = FetchType.LAZY)
  @JoinColumn(name = "parent_id")
  // Self-reference: the parent's genre_id, in the same identity space as this row's.
  private GenreTree parent;

}
