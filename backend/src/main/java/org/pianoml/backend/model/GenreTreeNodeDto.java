package org.pianoml.backend.model;

import lombok.Data;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Data
public class GenreTreeNodeDto {
  // A genre.id, the same identifier score.genre_id points at — NOT a MusicBrainz id,
  // whatever this comment used to claim. See GenreTree for why the two got confused.
  private UUID id;
  private String name;
  private UUID parent_id;
  private List<GenreTreeNodeDto> children = new ArrayList<>();
}
