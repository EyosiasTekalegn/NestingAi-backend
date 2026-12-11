# Nesting AI backend

Node.js API for the hybrid Nesting AI architecture. Normal interactive nesting remains in the existing browser/WebAssembly application. This service provides an authenticated native Nestbolt runner for heavier jobs and stores completed job history in Supabase.

## Architecture

- Frontend and browser engine: https://github.com/EyosiasTekalegn/NestingAi
- Backend: this repository
- Native engine: built from the existing Nestbolt source repository during the Docker build; no second engine implementation is maintained.
- Supabase: authentication and per-user nesting job history.
- Render: Docker web service.

## API

- `GET /health` — public service health check.
- `POST /api/nest` — authenticated native nesting job.
- `GET /api/jobs/:id` — retrieve one of the authenticated user's saved jobs.

Send a Supabase access token as `Authorization: Bearer <access_token>`.

Example request:

```json
{
  "library": { "parts": [] },
  "request": { "parts": [], "sheets": [] },
  "seconds": 30,
  "seed": 1,
  "repeatable": false
}
```

The library and request must be the real JSON structures produced by the existing Nestbolt importer and frontend. The abbreviated example above is only a shape illustration, not a valid nesting job.

A successful response contains the validated layout, report, and SVG/DXF exports encoded as base64. Jobs are persisted only after successful independent validation.

## Supabase setup

Run `supabase/schema.sql` in the SQL Editor of the Supabase project used by the frontend. It creates `public.nesting_jobs` and enables row-level security. Users can read only their own records.

## Render deployment

Create a new Render Web Service from this repository and select Docker. Set:

- `FRONTEND_ORIGINS` — comma-separated exact frontend origins, e.g. `https://your-app.vercel.app`. Include localhost only if needed for local development.
- `SUPABASE_URL` — your Supabase project URL.
- `SUPABASE_ANON_KEY` — the Supabase publishable/anon key. Never use a service-role key in the browser or this service.
- `NESTING_ENGINE_REF` — optional Git ref from the existing engine repository (defaults to `main`).

The Docker build compiles the existing `nestbolt` CLI from source. The first build can take several minutes. The service health endpoint is `/health`.

## Important integration note

The existing frontend currently runs its nesting engine in WebAssembly workers. This backend does not change that behavior or the frontend repository. The frontend must explicitly call `POST /api/nest` for server-side jobs; merely deploying this service does not switch the browser UI to it. Keep normal nesting local until that frontend integration is implemented and tested.
