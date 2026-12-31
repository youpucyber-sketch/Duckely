# Studley AI Tutor

An AI-powered personal academic learning platform that helps students upload their courses, practical exercises (TP), exams, and notes to learn progressively from beginner level to exam readiness — grounded strictly in verifiable document citations.

## Architecture Overview

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4 (light/dark mode), Fraunces + Plus Jakarta Sans + IBM Plex Mono typography, Recharts, `react-markdown`.
- **Backend**: Express (`server.ts`) mounting Vite middleware in development and serving `dist/` in production.
- **Database**: Cloud SQL for PostgreSQL via Drizzle ORM (`src/db/schema.ts`), strictly isolated per authenticated student (`user_id` foreign key across every table).
- **Authentication**: Firebase Authentication (Google Sign-In popup) with cryptographic server-side ID token verification via `firebase-admin/auth`.
- **AI & RAG Engine (`src/server/gemini.ts`, `src/utils/rag.ts`)**:
  - Multi-format extraction (`src/server/extract.ts`): PDF (`pdfjs-dist`), DOCX (`mammoth`), PPTX (`jszip` slide XML), TXT/Markdown, and PNG/JPG/WEBP OCR via Gemini multimodal.
  - SHA-256 duplicate content detection before ingestion.
  - Automatic document classification (`course | chapter | tp | exam | correction | notes | other`) with manual review/override and strict anti-fabrication rules.
  - Hybrid RAG retrieval blending `gemini-embedding-2` cosine similarity (65%) and multilingual FR/EN BM25 lexical scoring (35%), automatically falling back to pure BM25 if embeddings are unavailable.
  - Progressive 8-step AI Personal Tutor loop: `DIAGNOSE → EXPLAIN → DEMONSTRATE → QUESTION → EVALUATE → ADAPT → PRACTICE → VALIDATE`.
  - Voice tutor turn-based STT (`gemini-3.5-transcribe`) and WAV TTS (`gemini-3.8-flash-lite-tts`).

## Open-Source Candidate Audit (Phase 0)

External git repository cloning is unavailable in this container. Based on public repository indexing:
- **HKUDS/DeepTutor** — Apache-2.0; Python/FastAPI + Next.js reference for multi-step tutoring workflows and learner memory concepts.
- **CaviraOSS/pagelm** — CaviraOSS Community License (non-commercial restriction); React/Vite reference for notes, quizzes, and flashcards.
- **YashRai0/ai-study-assistant** — React/Express/MongoDB architecture; license requires direct repo inspection.
- **dudecrystal/FlashQuiz** — Not publicly indexed; unverified.

Decision: Implement a clean, cohesive TypeScript/Express/PostgreSQL architecture tailored directly to the specification with zero license conflicts.

## Database Schema & Migrations

12 normalized PostgreSQL tables defined in `src/db/schema.ts`:
`users`, `subjects`, `documents`, `document_chunks`, `concepts`, `tutor_sessions`, `tutor_messages`, `flashcards`, `study_notes`, `quizzes`, `quiz_attempts`, `moodle_connections`.

Push schema updates via:
```bash
npm run db:push
```

## Environment Variables

Copy `.env.example` and configure:
- `GEMINI_API_KEY` — required server-side key for Gemini tutoring, embeddings, classification, OCR, study tools, and neural voice.
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` — PostgreSQL connection parameters.
- `APP_URL` — hosted application URL.
- `MOODLE_DEFAULT_INSTANCE_URL`, `MOODLE_ALLOWED_HOSTS` — optional institutional Moodle boundaries.

## Local Development & Production

```bash
npm install
npm run db:push
npm run dev       # starts Express + Vite middleware on port 3000
npm run lint      # TypeScript type-check
npm run build     # builds client bundle into dist/
npm start         # serves production build + API on port 3000
```

## Run Unit Tests

```bash
npx --yes tsx --test src/utils/core.test.ts
```

## Moodle Security Boundary

- Never asks for, transmits, or stores Moodle passwords.
- Enforces public institutional HTTPS URLs and blocks loopback/private IP ranges.
- Uses one-time Web Service tokens (`core_webservice_get_site_info`) solely for live verification without persisting tokens.
- Manual document upload remains fully functional without Moodle.

## Remaining External Dependencies

- Live institutional Moodle course synchronization requires IT authorization for Web Services or OAuth/SSO.
- Real-time full-duplex WebSocket voice tutoring can be added in Phase 2 using Gemini Live API; turn-based STT + WAV TTS is implemented today.
- Scanned image-only PDFs require converting pages to PNG/JPG for OCR extraction.
