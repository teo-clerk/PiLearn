---
paths:
  - "backend/**"
  - "openapi/**"
---
# Backend conventions — Spring Boot, Liquibase, Maven

Loaded because you are touching `backend/` or the OpenAPI contract. Java 21, Spring Boot 3.5 (`spring-boot-starter-parent` in `backend/pom.xml`), package root `org.pianoml.backend`.

## Build & run

- Always `./mvnw` (wrapper checked in; `.mvn/wrapper`). `./mvnw -B clean verify` is the gate before a push — it runs the full test suite; `./mvnw test -Dtest=ClassName` for one class.
- Profiles: `local` (host dev, GCP SQL off, DEBUG logging), `gcloud` (Cloud SQL + Cloud Run), `job` (batch workload: no web layer, Liquibase disabled). Run locally with `-Dspring-boot.run.profiles=local`.
- Config is `application*.properties` with `${ENV:default}` placeholders (`DB_URL`, `DB_USERNAME`, `DB_PASSWORD`, `JWT_SECRET`, `STORAGE_*`). Add a new setting as a placeholder plus a line in `.env.example`; never a literal secret.
- `spring.main.lazy-initialization=true` and `open-in-view=false` are on: fetch relations explicitly in the service/repository, never rely on a lazy proxy inside a controller.

## Package layout (match it)

`api` (OpenAPI-generated interfaces) → `controller` (`@RestController` **implementing** the `*Api` interface) → `service` (`@Service`, transaction boundary) → `repository` (Spring Data JPA) ↔ `entity` (JPA, schema `pianoml`) ↔ `mapper` (MapStruct, `componentModel = "spring"`) · `exception` (`@ResponseStatus` exceptions + `GlobalExceptionHandler`) · `security` (`JwtAuthenticationFilter`, `JwtTokenProvider`, `SecurityUtils`) · `config` · feature packages `document`, `ingestion`, `omr`, `learning`, `library`, `profile`, `progress`, `storage`, `identity`.

- New endpoints start in `openapi/`; controllers implement the regenerated interface method, not a hand-written `@GetMapping`.
- Entities: `@Entity @Table(name = "…", schema = "pianoml")`, UUID ids (`GenerationType.UUID`), explicit `@Column(name = "snake_case")`, Lombok `@Data`. Never let an entity cross the API boundary — map to a generated model with MapStruct.
- Errors: throw a domain exception from `exception/` (carries `@ResponseStatus`); let `GlobalExceptionHandler` shape the response. No `try/catch` that returns 200 with an error body.
- Existing code uses `@Autowired` field injection; new classes may use constructor injection, but do not churn existing classes for style alone (`inherit-legacy-style`).
- Logging via Lombok `@Slf4j`; no `System.out`.
- Authorization: the JWT filter sets the principal; read the current user through `SecurityUtils`, never from a request parameter. Score/document access checks throw `ScoreAccessDeniedException` from the service, not the controller.

## Liquibase (the only way the schema changes)

- One file per change under `src/main/resources/db/changelog/changes/NNN-short-description.yaml`, `include`d **in order** in `db.changelog-master.yaml`; `NNN` is the next number, zero-padded.
- Each `changeSet` has a stable `id` derived from the filename, an `author`, `schemaName: pianoml` on every operation, and `preConditions` with `onFail: MARK_RAN` (`columnExists` / `tableExists` / `indexExists`) so a re-run on a partially-migrated database is safe.
- **Never edit an applied changeset** — Liquibase checksums it and the deploy fails. Fix forward with a new file. Reserved words are quoted (`QUOTE_RESERVED_WORDS` is global).
- Raw SQL only through `sqlFile` / `sql` changes when YAML cannot express it (see `013-exec-genre-tree-sql.yaml`); keep the SQL idempotent.
- The `job` profile runs with Liquibase disabled — the web service owns the schema; a batch job must never migrate.
- **Tests apply the same changelog to H2 in PostgreSQL mode** (`src/test/resources/application.properties`). A changeset that only works on real Postgres (Postgres-only types, functions, `CREATE EXTENSION`) breaks `./mvnw verify`; prefer portable YAML changes and, for raw SQL, check it under H2's `MODE=PostgreSQL` before committing.

## Tests

- Services: plain JUnit 5 + `@ExtendWith(MockitoExtension.class)` with `@Mock`/`@InjectMocks`; assertions with AssertJ, `@DisplayName` on behaviour-named methods (`validSecret_passesValidation`).
- Controllers / wiring: `@SpringBootTest @AutoConfigureMockMvc` (+ `@Transactional` when it writes) against the test `application.properties`; mock external clients with `@MockitoBean`. Keep these few — they are slow.
- A bug fix ships with a regression test named after the failure it guards; the JWT fail-fast test is the model.

## Do not

- Add `spring.jpa.hibernate.ddl-auto=update`, Flyway, or a second migration mechanism.
- Put business rules in controllers or mappers.
- Return entities from controllers, log secrets or tokens, or widen `SecurityFilterChain` matchers to make a test pass.
