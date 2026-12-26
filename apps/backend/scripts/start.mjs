#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Production entrypoint.
//
// Replaces `prisma migrate deploy && node dist/main`. With `&&`, a migration
// failure short-circuits and the app never starts — the platform reports only
// "healthcheck failed", with the actual cause buried or absent. This makes
// every startup phase explicit in the deploy log.
// ─────────────────────────────────────────────────────────────────────────────

import { spawnSync, spawn } from 'node:child_process'

const log = (msg) => console.log(`[startup] ${msg}`)
const fail = (msg) => console.error(`[startup] ERROR: ${msg}`)

// ── Configuration check ─────────────────────────────────────────────────────
// Catch missing variables here rather than letting them surface as an opaque
// crash or a hang three layers down.
const REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET']
const missing = REQUIRED.filter((name) => !process.env[name]?.trim())

if (missing.length > 0) {
  fail(`missing required environment variable(s): ${missing.join(', ')}`)
  fail('Set them in your platform\'s Variables tab and redeploy.')
  process.exit(1)
}

// ── Connection string sanity ────────────────────────────────────────────────
// Two mistakes account for nearly every failed first deploy, and both produce
// unhelpful errors from Prisma. Catch them by name instead.
for (const name of ['DATABASE_URL', 'DIRECT_URL']) {
  const value = process.env[name]?.trim()
  if (!value) continue

  // Pasting the whole `NAME=value` line into a platform's value field.
  if (value.startsWith(`${name}=`)) {
    fail(`${name} contains the variable name in its value.`)
    fail(`It starts with "${name}=". Paste only the part AFTER the "=".`)
    process.exit(1)
  }

  // Template placeholders left unsubstituted. Prisma reports this as
  // "invalid domain character", which does not point at the cause.
  if (/[<>]/.test(value)) {
    const placeholder = value.match(/<[^>]*>/)?.[0] ?? '<...>'
    fail(`${name} still contains the placeholder ${placeholder}.`)
    fail('Copy the real connection string from Supabase →')
    fail('Project Settings → Database → Connection string.')
    process.exit(1)
  }

  // An unencoded '@' in the password splits the URL at the wrong place: the
  // parser reads everything before the FIRST '@' as credentials, so the
  // username and host are both wrong. Postgres then reports plain
  // "authentication failed", which points at the password rather than at its
  // encoding.
  const afterScheme = value.slice(value.indexOf('://') + 3)
  const authority = afterScheme.split('/')[0]
  if ((authority.match(/@/g) ?? []).length > 1) {
    fail(`${name} has more than one "@" before the host.`)
    fail('A password containing @ : / ? # or % must be percent-encoded:')
    fail('  @ → %40   : → %3A   / → %2F   ? → %3F   # → %23   % → %25')
    fail('For example admin@example becomes admin%40example.')
    process.exit(1)
  }

  if (!value.startsWith('postgres://') && !value.startsWith('postgresql://')) {
    fail(`${name} must start with postgresql:// — got "${value.slice(0, 24)}…"`)
    process.exit(1)
  }
}

if (!process.env.DIRECT_URL?.trim()) {
  // Not fatal — Prisma falls back to DATABASE_URL — but if that points at a
  // connection pooler, migrations will fail or half-apply.
  log('DIRECT_URL is not set; migrations will use DATABASE_URL.')
  log('If DATABASE_URL is a pooler (port 6543), set DIRECT_URL to the direct')
  log('connection (port 5432) or migrations will fail.')
}

const redacted = (url) => (url ?? '').replace(/:\/\/[^@]*@/, '://***@')
log(`database: ${redacted(process.env.DATABASE_URL)}`)
log(`migrations via: ${redacted(process.env.DIRECT_URL ?? process.env.DATABASE_URL)}`)

// ── Migrations ──────────────────────────────────────────────────────────────
log('applying migrations…')
const migrate = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

if (migrate.status !== 0) {
  fail(`prisma migrate deploy exited with code ${migrate.status}`)
  fail('The API will not start against a schema it cannot verify.')
  fail('Common causes: DIRECT_URL unset or pointing at the pooler; the')
  fail('database is unreachable; or credentials are wrong.')
  process.exit(1)
}

log('migrations applied')

// ── Application ─────────────────────────────────────────────────────────────
// Started before the seed, not after. The platform's health check starts its
// clock when the container does, and seeding writes tens of thousands of rows
// — over a network connection that can outlast the window, at which point a
// deploy that is working is killed for being slow. Migrations still block,
// because serving against an unverified schema is a real fault; seeding is
// only data, and a brand-new database has no users to serve wrongly anyway.
log(`starting API on port ${process.env.PORT ?? 3001}…`)

const app = spawn('node', ['dist/main'], { stdio: 'inherit' })

// ── First-run seed ──────────────────────────────────────────────────────────
// A freshly provisioned database has the right shape and nothing in it, so
// every sign-in fails and the Bible pages are empty. Seeding here means a new
// environment comes up usable instead of needing a console session that is
// easy to forget — which is how a database can look deployed and be useless.
//
// Guarded on the database being empty rather than on an env flag: a flag can
// be left switched on by accident, and this way an ordinary deploy skips the
// work without being told to. The seed only upserts, so a re-run would be
// harmless regardless; the guard just avoids spending the minutes.
const seedIfEmpty = () => {
  const check = spawnSync('node', ['scripts/is-seeded.mjs'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  const verdict = (check.stdout ?? '').trim()

  if (verdict === 'seeded') return log('database already has data — skipping seed')
  if (verdict !== 'empty') return log('could not tell whether the database is seeded — skipping seed')

  log('database is empty — seeding in the background…')
  const seeded = spawnSync('npx', ['prisma', 'db', 'seed'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  // A failed seed is not fatal: an empty but structurally correct database is
  // better than a dead service, and the seed can still be run by hand.
  log(seeded.status === 0 ? 'seed complete' : 'seed failed — the API is still up')
}

// ── Platform owner ────────────────────────────────────────────────────────
// Runs every boot, not just the first: an existing database may predate this
// and still have no SUPER_ADMIN, which leaves the business console
// unreachable. Does nothing unless SUPER_ADMIN_EMAIL is set.
const provisionOwner = () => {
  spawnSync('node', ['scripts/provision-admin.mjs'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
}

// Off the critical path: the API is already accepting requests, and nothing
// here can stop it serving.
setTimeout(() => { seedIfEmpty(); provisionOwner() }, 0)

// Forward termination so the platform's stop signal reaches the app rather
// than being swallowed by this wrapper.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => app.kill(signal))
}

app.on('exit', (code) => process.exit(code ?? 0))
