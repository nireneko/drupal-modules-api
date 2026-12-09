# Drupal Modules API

Public, Open Source API for querying Drupal contributed module releases compatible with a target Drupal core version and tracking module upgrade outcomes between Drupal core majors.

Built with **TypeScript**, **Hono**, **Cloudflare Workers**, and **Cloudflare D1 (SQLite)**.

## Features

- **Read-through D1 cache** for `updates.drupal.org` release history XML with configurable TTL (default 14 days) and automatic `stale: true` fallback when upstream is unavailable.
- **Drupal Semver & Core Compatibility Engine** supporting caret (`^`), tilde (`~`), compound ranges (`>=10 <12`), hyphen ranges (`10.x - 11.x`), OR branches (`||`), and legacy `8.x-` module version normalization.
- **HTTP Caching** with `Cache-Control: public, max-age=86400`, SHA-256 `ETag`, and `304 Not Modified` support.
- **Append-only Upgrade History** (`POST` / `GET /api/v1/drupal-modules/upgrades`) to record and query real-world module upgrade attempts across Drupal core majors.
- **Native Cloudflare Workers Rate Limiting** (`READ_LIMITER` and `WRITE_LIMITER`) with zero external dependencies.
- **OpenAPI 3.1 & Interactive Docs** auto-generated at `/openapi.json` and `/docs` (Scalar).
- **Public & CORS-enabled**: no API key required.

## Tech Stack

- [Hono](https://hono.dev/) + `@hono/zod-openapi` + `zod` + `@scalar/hono-api-reference`
- [Cloudflare D1](https://developers.cloudflare.com/d1/) + [Drizzle ORM](https://orm.drizzle.team/) + `drizzle-kit`
- [`fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser)
- [Vitest](https://vitest.dev/) + `@cloudflare/vitest-pool-workers`

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check (`{ "status": "ok" }`, does not query D1). |
| `GET` | `/openapi.json` | Auto-generated OpenAPI 3.1 specification. |
| `GET` | `/docs` | Interactive Scalar API documentation. |
| `GET` | `/api/v1/drupal-modules/versions` | Published releases compatible with `core` for a comma-separated list of `modules`. |
| `POST` | `/api/v1/drupal-modules/upgrades` | Record a module upgrade attempt (`success` or `failed`). |
| `GET` | `/api/v1/drupal-modules/upgrades` | Query upgrade history by `module` and `from_version` (normalized to `major.minor`). |

## Getting Started

### Prerequisites

- Node.js 20+
- npm

### Install & Run Locally

```bash
npm install
npm run db:migrate:local
npm run dev
```

The API will be available locally via Wrangler:
- Health check: `http://127.0.0.1:8787/health`
- OpenAPI spec: `http://127.0.0.1:8787/openapi.json`
- Interactive docs: `http://127.0.0.1:8787/docs`

### Verification & Tests

```bash
npm run typecheck
npm test
```

## Configuration (`wrangler.jsonc`)

| Variable | Default | Description |
|---|---|---|
| `APP_NAME` | `Drupal Modules API` | Title shown in OpenAPI spec. |
| `APP_VERSION` | `1.0.0` | Version shown in OpenAPI spec. |
| `API_V1_PREFIX` | `/api/v1` | API base prefix. |
| `DRUPAL_CACHE_TTL_SECONDS` | `1209600` | D1 cache TTL in seconds (14 days). |
| `DRUPAL_HTTP_CACHE_MAX_AGE_SECONDS` | `86400` | `Cache-Control` max-age in seconds (24 hours). |
| `DRUPAL_REQUEST_TIMEOUT_SECONDS` | `15` | Upstream HTTP timeout for `updates.drupal.org`. |
| `DRUPAL_MAX_MODULES_PER_REQUEST` | `20` | Maximum modules per `GET /versions` request. |

## License

MIT
