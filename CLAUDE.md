# PiLearn — Development Guide

Adaptive piano-learning assistant: upload a sheet-music PDF → OMR → MusicXML/MIDI → a step-by-step practice roadmap that listens while you play. It is the **PiLearn pivot of the deployed PianoML codebase** (`docs/AUDIT_AND_REFACTOR.md`) — most infrastructure predates the pivot; the pedagogy layer is what is being built (`docs/PRODUCT_SPEC.md`, `docs/IMPLEMENTATION_ROADMAP.md`).

## Layout

| Part | Stack | Where |
|---|---|---|
| Backend | Java 21, Spring Boot (Maven wrapper), Spring Data JPA + PostgreSQL, Liquibase, Spring Security + JWT, MapStruct, Lombok, springdoc | `backend/` — rules in `.claude/rules/backend.md` |
| Frontend | Angular 21 (SSR), OpenSheetMusicDisplay, Tone.js + SpessaSynth, WebMIDI | `frontend/` |
| Worker | Python 3.11/3.12, FastAPI, Redis queue; OMR container (homr + MuseScore) | `worker/`, `docker-compose.yml` |
| Storage | S3-compatible (MinIO locally, `spring.cloud.aws`) | bucket `pilearn-media` |
| API contract | OpenAPI spec is the source of truth — backend controllers implement generated `*Api` interfaces, frontend runs `npm run generate:api` | `openapi/` |

## Essential Commands

- **Whole stack:** `cp .env.example .env` (first time), then `tools/dev-up.sh` (`--infra-only`, `--no-worker`, `--backend-in-docker`); `tools/dev-down.sh`; `tools/dev-reset-db.sh`
- **Backend:** `cd backend && ./mvnw spring-boot:run -Dspring-boot.run.profiles=local` · verify before pushing: `./mvnw -B clean verify` · Swagger at `/swagger-ui.html`
- **Frontend:** `cd frontend && npm start` (proxy → `localhost:8080`; `npm run start-remote` targets the hosted API on purpose) · `npm test` · `npm run generate:api` after any OpenAPI change · `npm run e2e`
- **Worker:** `cd worker && python3.12 -m venv .venv && .venv/bin/pip install -e ".[dev]" && .venv/bin/pytest tests -q`
- Runbooks: `docs/LOCAL_DEV_RUNBOOK.md` (day-to-day), `docs/PHASE0_SETUP.md` (first-time secrets, wrapper, prerequisites), `docs/E2E_SMOKE_TEST.md`.

## Rules that apply everywhere

- **Secrets come from `.env` / environment placeholders, never from source.** `JWT_SECRET` is validated fail-fast (`JwtProperties`); a missing or placeholder value must stop the app, not fall back to a default.
- **Schema changes are Liquibase changesets, never `ddl-auto`.** `spring.jpa.hibernate.ddl-auto=none` is deliberate; an entity edit without a changeset is a broken deploy.
- **API-first.** Change `openapi/` first, regenerate on both sides, then implement — hand-written controller signatures drift from the client.
- **Use the wrappers.** `./mvnw`, never a global `mvn`; Node and Python versions are pinned in `.tool-versions`.
- Per-directory conventions load automatically from `.claude/rules/` when you touch matching files (`backend/**` today). Keep this file short; put subsystem rules there.

## graphify

This project has a knowledge graph at `graphify-out/` (rebuilt by the git post-commit hook). For codebase questions run `graphify query "<question>"` first; `graphify path "<A>" "<B>"` for relationships, `graphify explain "<concept>"` for one node. Read `graphify-out/GRAPH_REPORT.md` only for broad architecture review.
