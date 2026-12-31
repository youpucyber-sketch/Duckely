# Duckely — University Learning & AI Tutor

Duckely is a clean, typography-focused university learning platform built on React, TypeScript, Vite, Express, PostgreSQL (Drizzle ORM), Firebase Auth, Gemini AI, and OpenRouter Jev 1.16 (`POST /api/v1/decisions`).

## Key Features

- **5 Primary Sections**: `Home`, `My Courses`, `AI Tutor`, `Practice`, `My Progress` (plus `Settings` for university setup, Moodle, AI status, and voice preview).
- **First-Time Onboarding**: Guides students through manual module setup or structured timetable extraction with editable review before saving. Moodle integration is temporarily marked **Coming Soon**.
- **Lessons & Exercises**: Every module keeps exactly two primary content sections (`Lessons` and `Exercises`).
- **Integrated PDF Viewer**: Renders uploaded PDFs natively on desktop and mobile with `pdfjs-dist` `<canvas>` (page navigation, zoom, rename, move module/section, Jev verification warning actions with persistent Keep/Move state, and delete).
- **Document Verification via OpenRouter Jev 1.16**: Calls `POST https://openrouter.ai/api/v1/decisions` with `model: "typesafe/jev-1.16"`, multi-page sampling, content-hash caching, conservative thresholds, and honest local fallback when `OPENROUTER_API_KEY` is unset.
- **Module-First AI Tutor & Session Rollover**: 3-step flow (choose module → set 1–5 starting level once → module-specific `Session N`). Automatically summarizes and archives sessions after 20 persisted messages while creating one linked successor session without deleting raw history.

## Environment Variables

See `.env.example`:
- `GEMINI_API_KEY` — Gemini API key (required for AI Tutor, memory summaries, embeddings, timetable extraction, voice).
- `GEMINI_TUTOR_MODEL` — Optional override (default: `gemini-3.8-flash`).
- `GEMINI_LIGHT_MODEL` — Optional override (default: `gemini-3.5-flash-lite`).
- `GEMINI_EMBEDDING_MODEL` — Optional override (default: `gemini-embedding-2`, 3072 dimensions).
- `OPENROUTER_API_KEY` — OpenRouter API key for live Jev 1.16 document verification.
- `OPENROUTER_JEV_MODEL` — Optional override (default: `typesafe/jev-1.16`).
- `TUTOR_ROLLOVER_MESSAGE_THRESHOLD` — Optional override for automatic session rollover (default: `20` persisted messages).
- `TUTOR_MEMORY_EXCHANGE_THRESHOLD` — Optional override for internal context safeguard (default: `10`).
- `TUTOR_RECENT_MESSAGES_WINDOW` — Optional override (default: `8`).
- `MOODLE_TOKEN_SECRET` — Dedicated random secret for AES-256-GCM encryption of Moodle Web Service tokens on the backend (dormant while Moodle UI is disabled).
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
- Direct Moodle integration is temporarily disabled in the UI (`Coming Soon`). Existing backend routes, encryption helpers, and database tables remain dormant and intact.
- Original PDF files up to 10 MB are stored in the user-isolated `document_files` table in PostgreSQL for in-app viewing.
