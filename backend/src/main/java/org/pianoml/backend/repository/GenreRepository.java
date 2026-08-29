package org.pianoml.backend.repository;

import org.pianoml.backend.entity.Genre;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.CrudRepository;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface GenreRepository extends CrudRepository<Genre, UUID> {

  List<Genre> findByNameContainingIgnoreCase(String name);

  Optional<Genre> findById(UUID id);

  @Query("SELECT g.id, g.mbid, g.name, COUNT(s), g.description " +
         "FROM Genre g LEFT JOIN Score s ON s.genre = g AND (s.deleted = false OR s.deleted IS NULL) " +
         "GROUP BY g.id, g.mbid, g.name ORDER BY g.name ASC")
  List<Object[]> findAllWithScoreCountRaw();

  @Query("SELECT g.id, g.mbid, g.name, COUNT(s), g.description " +
         "FROM Genre g LEFT JOIN Score s ON s.genre = g AND (s.deleted = false OR s.deleted IS NULL) " +
         "WHERE g.mbid = :id GROUP BY g.id, g.mbid, g.name")
  Optional<Object[]> findByIdWithScoreCountRaw(UUID id);

  // Batch lookup by the internal, app-generated id. This is what resolves
  // genre_tree.genre_id to a name — see GenreTreeService.getTree.
  List<Genre> findByIdIn(Collection<UUID> ids);

  // findByMbidIn and findByMbid were declared here for a genre_tree keyed on
  // MusicBrainz ids and never called: every query in this application, including
  // ScoreRepositoryImpl's genre_tree joins, resolves a genre by its internal id.
  // Left in place they read as evidence for the MBID story the comments used to tell,
  // and the next person to touch genre_tree would reasonably believe them.
}
