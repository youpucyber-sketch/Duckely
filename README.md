# Duckely — University Learning & AI Tutor

Duckely is a clean, typography-focused university learning platform built on React, TypeScript, Vite, Express, PostgreSQL (Drizzle ORM), Firebase Auth, Gemini AI, and OpenRouter Jev 1.16 (`POST /api/v1/decisions`).

## Key Features

- **5 Primary Sections**: `Home`, `My Courses`, `AI Tutor`, `Practice`, `My Progress` (plus `Settings` for university setup, Moodle, AI status, and voice preview).
- **First-Time Onboarding**: Asks *"Does your university use Moodle?"* with authorized Moodle Web Services course detection (zero password storage) or manual setup with optional timetable upload.
- **Lessons & Exercises**: Every module keeps exactly two primary content sections (`Lessons` and `Exercises`).
- **Integrated PDF Viewer**: Renders uploaded PDFs natively on desktop and mobile with `pdfjs-dist` `<canvas>` (page navigation, zoom, rename, move module/section, Jev verification warning actions, and delete).
- **Document Verification via OpenRouter Jev 1.16**: Calls `POST https://openrouter.ai/api/v1/decisions` with `model: "typesafe/jev-1.16"`, local pre-filtering, content-hash caching, conservative thresholds, and honest local fallback when `OPENROUTER_API_KEY` is unset.
- **3-Layer AI Tutor Memory**: Layer 1 (recent messages window), Layer 2 (structured JSON session memory summarized roughly every 10 exchanges without deleting raw messages), Layer 3 (persistent module learning profile connected to `My Progress`).

## Environment Variables

See `.env.example`:
- `GEMINI_API_KEY` — Gemini API key (required for AI Tutor, memory summaries, embeddings, timetable extraction, voice).
- `GEMINI_TUTOR_MODEL` — Optional override (default: `gemini-helium`).
- `GEMINI_LIGHT_MODEL` — Optional override (default: `gemini-helium`).
- `GEMINI_EMBEDDING_MODEL` — Optional override (default: `gemini-embedding-2`).
- `OPENROUTER_API_KEY` — OpenRouter API key for live Jev 1.16 document verification.
- `OPENROUTER_JEV_MODEL` — Optional override (default: `typesafe/jev-1.16`).
- `TUTOR_MEMORY_EXCHANGE_THRESHOLD` — Optional override (default: `10`).
- `TUTOR_RECENT_MESSAGES_WINDOW` — Optional override (default: `8`).
- `MOODLE_TOKEN_SECRET` — Dedicated random secret for AES-256-GCM encryption of Moodle Web Service tokens on the backend.
- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` — PostgreSQL connection settings.

## Database Migrations

```bash
npm run db:push
```

## Development & Production

```bash
npm run dev      # Express + Vite middleware on port 3000
npm run lint     # TypeScript type-check (tsc --noEmit)
npm run build    # Production Vite bundle in dist/
npm start        # Production Express server (tsx server.ts)
```

## Unit Tests

```bash
npx --yes tsx --test src/utils/core.test.ts src/utils/duckely.test.ts
```

## Notes & Limitations

- Live OpenRouter Jev 1.16 verification requires `OPENROUTER_API_KEY`; without it, Duckely falls back transparently to local heuristic checks labeled `local check`.
- Live Moodle Web Services course import requires an institutional HTTPS Moodle URL with Web Services enabled and an authorized Web Service token. Moodle passwords are never requested or stored.
- Original PDF files up to 10 MB are stored in the user-isolated `document_files` table in PostgreSQL for in-app viewing.
