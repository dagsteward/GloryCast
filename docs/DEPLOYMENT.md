# GloryCast — deployment

Three pieces, deployed differently:

| Piece | Where | Why |
|---|---|---|
| API (`apps/backend`) | Railway | Long-lived HTTP service |
| Database | Supabase Postgres | Managed, with pooling and backups |
| Remote guests | LiveKit Cloud | Needs TURN servers in several regions |
| Desktop app | Installer via GitHub Releases | Native binary; needs the operator's GPU and devices |

Your **outgoing** video never touches your infrastructure. The desktop app pushes
RTMP **directly** to YouTube/Facebook, so adding churches costs you no bandwidth.

Remote guests are the one exception, and only on the way **in**: a guest's camera
has to reach the operator's machine somehow, and a browser cannot be dialled
directly. That traffic goes through LiveKit, and it is per-guest-minute rather
than per-viewer — a service with 2,000 watching and two remote speakers pays for
the two.

---

## 1. Signing keys

Run once:

```bash
node apps/backend/scripts/generate-license-keys.mjs
```

- **Private key** → Railway variable `LICENSE_PRIVATE_KEY`. Never commit it.
  Anyone holding it can mint unlimited licences for your product.
- **Public key** → replace `LICENSE_PUBLIC_KEY` in
  `apps/desktop/src/main/licensing.ts`. Safe to commit; it can only verify.

Store the private key in a password manager as well as Railway. Losing it means
you can no longer issue or renew **any** licence, and the only recovery is
shipping a new app version with a new public key.

Rotating the pair invalidates every licence in the field. Treat it as permanent.

---

## 2. Supabase

Supabase gives you two connection strings and **they are not interchangeable**.
Both use the **pooler host**; they differ only by port.

| Variable | Host | Port | Mode | Used for |
|---|---|---|---|---|
| `DATABASE_URL` | `aws-0-<region>.pooler.supabase.com` | 6543 | transaction | All runtime queries |
| `DIRECT_URL` | `aws-0-<region>.pooler.supabase.com` | 5432 | session | Migrations only |

Runtime uses the transaction pooler because Postgres allows only a few dozen
direct connections, and a container opening one per request exhausts them under
Sunday load. Migrations need **session** mode, because transaction pooling
cannot run the session-level statements and advisory locks they rely on.

> **Do not use `db.<ref>.supabase.co:5432` for `DIRECT_URL`.**
> That hostname is IPv6-only on current Supabase projects. Any host without
> IPv6 egress — Railway included — fails with
> `P1001: Can't reach database server`. The session-mode pooler on port 5432 is
> the IPv4-reachable equivalent and is what you want.

> **Copy the host from the dashboard — do not reconstruct it.**
> The prefix is `aws-0` or `aws-1` depending on which cluster the project
> landed on, and it is not derivable from the region. A wrong prefix resolves
> and connects, then fails with
> `FATAL: (ENOTFOUND) tenant/user postgres.<ref> not found`, which reads like a
> credentials problem but is actually the wrong host.
>
> To identify the right one empirically, probe with any password: "tenant not
> found" means wrong host, while "password authentication failed" means the
> tenant is there.
>
> ```bash
> psql "postgresql://postgres.<ref>:probe@aws-1-<region>.pooler.supabase.com:5432/postgres" -c "select 1"
> ```

Copy both strings from **Project Settings → Database → Connection string**.
Do not hand-edit a template: the region and the username format
(`postgres.<ref>`, not `postgres`) both vary by project.

```
DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=1
DIRECT_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

The `pgbouncer=true` and `connection_limit=1` parameters are required, not
optional — without them Prisma prepares statements the pooler cannot reuse and
you get intermittent `prepared statement already exists` errors under load.

### Do not run `supabase init`

Prisma owns the schema. Supabase's CLI migrations are a second, competing
migration system over the same database — running both guarantees they diverge
and that one overwrites the other's changes.

Use the Supabase dashboard for inspection and backups. Apply schema changes only
through:

```bash
npx prisma migrate dev --name <change>     # locally, creates the migration
npx prisma migrate deploy                  # in CI/Railway, applies it
```

You do not need the Supabase JS client or the publishable key. GloryCast has its
own JWT auth and talks to Postgres through Prisma.

---

## 3. Railway

1. New project → deploy from this GitHub repo.
2. Leave the root directory as `/` — this is an npm-workspaces monorepo and the
   `Dockerfile` at the root is what builds correctly.

   Setting it to `apps/backend` looks reasonable and breaks the deploy in a way
   that is hard to read: Railway then builds from that folder, `railway.json`
   at the repo root is no longer read, so the start command and health check
   settings silently come from the dashboard instead. The symptom is a build
   and deploy that both go green followed by `Healthcheck failure` after the
   full retry window, because the container died on its first line and the
   platform spent five minutes polling a corpse. If a deploy fails that way,
   check this setting before anything else.
3. Add a **Redis** service (Supabase has no Redis; Bull queues and caching need
   it).
4. Set variables:

```
NODE_ENV=production
DATABASE_URL=...        # Supabase pooler, port 6543
DIRECT_URL=...          # Supabase direct, port 5432
REDIS_URL=...           # from the Railway Redis service
JWT_SECRET=...          # 32+ random chars
JWT_REFRESH_SECRET=...  # 32+ random chars, different
LICENSE_PRIVATE_KEY=... # full PEM including BEGIN/END lines
PADDLE_WEBHOOK_SECRET=...
CORS_ORIGINS=https://glorycast.ai

# Remote guests — see section 4. Omit these and calls refuse to start,
# which is deliberate: the alternative is a guest who cannot join and
# nothing anywhere saying why.
LIVEKIT_URL=wss://<your-project>.livekit.cloud
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
```

`PORT` is injected by Railway; the app already reads it and binds `0.0.0.0`.

Migrations run automatically on boot (`prisma migrate deploy`), so a deploy can
never serve a schema the database does not have.

Health check: `/api/v1/health`.

---

## 3b. The platform owner

A fresh database has no `SUPER_ADMIN`. The seed creates a demo church admin
and a producer; neither can reach the business console or issue a licence.
So set these on the API service before, or with, the first deploy:

| Variable | Required | Notes |
|---|---|---|
| `SUPER_ADMIN_EMAIL` | yes | Nothing is provisioned without it |
| `SUPER_ADMIN_PASSWORD` | on first create | At least 12 characters; ignored once the account exists |
| `SUPER_ADMIN_NAME` | no | "First Last"; defaults to "Platform Owner" |

Provisioning runs on **every** boot and is idempotent, so an existing
database that predates this will get its owner on the next deploy.

**The password is set only when the account is created.** If the account is
already there, only the role is raised. Otherwise a restart would undo a
password changed in the app, and a leaked variable would stay a live
credential. To change it later, use the app, not the environment.

Role lives on `ChurchMember`, not `User`, so the owner is given a membership
— their existing default one, else the first church, else a new `platform`
church. Raising an account by hand means updating `ChurchMember.role`;
`User` has no role column.

## 4. LiveKit Cloud — remote guests

Guests join a call from a browser with nothing to install. That needs a media
server with TURN relays, because a guest on a corporate or hotel network cannot
be reached directly and a plain peer connection simply fails there.

**Use LiveKit Cloud rather than self-hosting.** The server part is easy; the TURN
estate is not. Self-hosted, the guests who fail are exactly the ones on locked-down
networks, it will work in your own office, and you will find out on a Sunday.

1. Create a project at <https://cloud.livekit.io>.
2. Copy the **project URL** and an **API key / secret** pair.
3. Add to Railway:

```
LIVEKIT_URL=wss://<your-project>.livekit.cloud
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
```

`LIVEKIT_URL` **must** be `wss://`, not `ws://`. The console and the guest page
are served over https, and a browser refuses to open an insecure socket from a
secure page. It fails as a mixed-content block, which reads like a network fault
and is not one.

**Do not leave the development key in place.** `devkey` / `devsecret` are written
in this repo and in LiveKit's own documentation, so on a deployed server anyone
could mint a token for your project. The API refuses to issue tokens when
`NODE_ENV=production` and either the development key, a `ws://` address or a
localhost address is still configured — it would rather fail loudly at setup than
quietly at a service.

### Check it before you need it

```
curl https://<your-api>/api/v1/calls/health
```

`{"ready":true,...}` means the key was accepted and the server answered. Anything
else names what is wrong. It needs no licence and no guest, so it is worth running
straight after a deploy rather than discovering the answer from a speaker who
cannot join.

### Cost, roughly

LiveKit Cloud bills per participant-minute, with a free tier that covers testing.
Only guests and the studio's own connection count — the congregation watches on
YouTube or Facebook and never touches it. A one-hour service with two remote
speakers is about three participant-hours.

### Self-hosting instead

`infrastructure/docker/docker-compose.yml` runs LiveKit locally and is what
development uses. If you deploy it yourself you will also need a TURN server with
a public address and open UDP, and certificates for `wss://`. It is a real piece
of operations work, and it is why the recommendation above is what it is.

---

## 5. Paddle

1. Create the annual subscription product.
2. Webhook → `https://<your-app>.up.railway.app/api/v1/licence/webhook/paddle`
3. Copy the signing secret into `PADDLE_WEBHOOK_SECRET`.
4. Pass `email` and `organisation` in Paddle's `custom_data` on checkout.
   The webhook **refuses to guess an email** — a licence issued to the wrong
   address is worse than one that needs a support ticket to place.

Optional `custom_data`: `seats` (default 2), `termDays` (default 365).

---

## 6. Desktop build

Point the installer at production at build time:

```bash
cd apps/desktop
VITE_API_URL=https://<your-app>.up.railway.app npm run build
npm run dist
```

`VITE_API_URL` is baked in — it sets the API base **and** the packaged
Content-Security-Policy. Building without it produces an installer that calls
`localhost:3001` on every customer's machine.

---

## Still missing before you can take money

- **Licence delivery.** The webhook mints a key and logs it; nothing emails it.
  A customer would pay and receive nothing. Needs Resend or Postmark wiring in.
- **A live test.** The endpoints compile and the crypto is verified, but no
  request has hit a real database yet.
- **A LiveKit Cloud project.** Remote guests work end to end against a LiveKit
  server, but nothing is provisioned in production yet. Until section 4 is done,
  `calls/health` reports not ready and Open a call refuses.
