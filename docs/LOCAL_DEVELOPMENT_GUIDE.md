# Local development

Requirements: a Node version compatible with the checked-in Vite 8 toolchain, npm, and an isolated PostgreSQL environment only if exercising database-backed API routes. Copy `frontend/.env.example` to a local ignored environment file and fill only non-production test values. Never use production credentials or data in local tests.

From PowerShell:

```powershell
Set-Location C:\xampp\htdocs\cpgiranezahealth\frontend
npm install
npm run typecheck
npm run test:api
npm run build
node db/scripts/verify-schema.mjs
```

Vite development defaults to `http://127.0.0.1:4001/api`; set `VITE_API_BASE_URL` only when the local API is intentionally hosted elsewhere. `npm run dev` starts the frontend only. It does not create or start a PostgreSQL database, R2, Brevo, or a Vercel function runtime. All API tests use synthetic accounts and mocked providers/database responses.

For a local Vercel Functions preview, use the owner’s approved Vercel CLI installation and isolated environment. Do not use `vercel --prod`, do not link a new project, and do not load production secrets as part of local development.
