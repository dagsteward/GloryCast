import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { ValidationPipe, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import fastifyHelmet from '@fastify/helmet'
import fastifyCompress from '@fastify/compress'
import fastifyStatic from '@fastify/static'
import { join } from 'path'
import { AppModule } from './app.module'
import { HttpExceptionFilter } from './common/filters/http-exception.filter'
import { TransformInterceptor } from './common/interceptors/transform.interceptor'
import { resolveDownload, resolveAsset, noBuildPage, releasesArePrivate, releaseToken, type Build } from './downloads'
import { Readable } from 'node:stream'

async function bootstrap() {
  const logger = new Logger('GloryCast API')

  const adapter = new FastifyAdapter({
    logger: process.env.NODE_ENV === 'development',
    trustProxy: true,
  })

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    // Payment webhooks are HMAC-signed over the EXACT bytes received. Fastify
    // parses JSON and discards the original text, and re-serialising the
    // parsed object produces different bytes — key order and whitespace both
    // differ — so a signature could never match. Nest's rawBody option keeps
    // the original buffer on request.rawBody without fighting Fastify's own
    // parser registration.
    { bufferLogs: true, rawBody: true },
  )

  const config = app.get(ConfigService)
  const port      = config.get<number>('port')!
  const prefix    = config.get<string>('apiPrefix')!
  const origins   = config.get<string[]>('corsOrigins')!
  const isDev     = config.get<string>('nodeEnv') === 'development'
  const swaggerOn = config.get<boolean>('swagger.enabled')!

  // ── Security ───────────────────────────────────────────────────────────────
  await app.register(fastifyHelmet as any, {
    contentSecurityPolicy: false, // handled at nginx level
  })
  await app.register(fastifyCompress as any)

  // Business console — a small static SPA served alongside the API, under a
  // path outside app.setGlobalPrefix() so it is reachable at /admin rather
  // than /api/v1/admin. It authenticates against the same /auth/login and
  // /admin/* endpoints as any other client; nothing here bypasses the JWT
  // guards on those routes.
  await app.register(fastifyStatic as any, {
    root: join(__dirname, '..', 'public', 'admin'),
    prefix: '/admin/',
    decorateReply: false,
  })

  // The guest page for calls. Every /call/<room> serves the same page --
  // the room is read from the path by the page itself, so there is no
  // route to add per call, and a guest needs no account to reach it.
  await app.register(fastifyStatic as any, {
    root: join(__dirname, '..', 'public', 'call'),
    prefix: '/call/',
    // The one registration allowed to decorate, so reply.sendFile exists
    // for the catch-all below; the others must stay false or fastify-static
    // refuses to register twice.
    decorateReply: true,
    wildcard: false,
  })
  // Any room name under /call/ lands on the same document: the page reads
  // the room out of the path, so no route is added per call.
  app.getHttpAdapter().getInstance().get('/call/*', (_req: unknown, reply: any) =>
    reply.sendFile('index.html', join(__dirname, '..', 'public', 'call')))

  // The download buttons on the site. Outside setGlobalPrefix() because the
  // site links to /download/..., and a redirect rather than a proxy so the
  // bytes come from GitHub's CDN and never through this server.
  const http = app.getHttpAdapter().getInstance()
  const serveDownload = async (build: Build, reply: any) => {
    const found = await resolveDownload(build)
    if (!found) {
      return reply.code(503).type('text/html; charset=utf-8').send(noBuildPage(
        build === 'windows' ? 'windows' : 'macos-arm64',
      ))
    }

    // A public repository is served by redirect: GitHub's CDN is faster
    // than this server and costs it nothing.
    if (!releasesArePrivate()) return reply.redirect(302, found.url)

    // A private one cannot be. The customer has no access to the asset, so
    // the bytes come through here, streamed rather than buffered — a
    // 127 MB installer held in memory per concurrent download would take
    // the API down long before the bandwidth bill arrived.
    const token = releaseToken()
    if (!token) {
      logger.error('RELEASES_PRIVATE is set but GITHUB_TOKEN is not — downloads cannot be served.')
      return reply.code(503).type('text/html; charset=utf-8').send(noBuildPage(
        build === 'windows' ? 'windows' : 'macos-arm64',
      ))
    }

    const upstream = await fetch(found.apiUrl, {
      headers: {
        accept: 'application/octet-stream',
        authorization: `Bearer ${token}`,
        'user-agent': 'GloryCast-Site',
      },
      redirect: 'follow',
    })
    if (!upstream.ok || !upstream.body) {
      logger.error(`Could not fetch ${found.filename}: GitHub returned ${upstream.status}`)
      return reply.code(502).type('text/html; charset=utf-8').send(noBuildPage(
        build === 'windows' ? 'windows' : 'macos-arm64',
      ))
    }

    const length = upstream.headers.get('content-length')
    reply
      .header('content-type', 'application/octet-stream')
      // Quoted, because the filename has spaces in it.
      .header('content-disposition', `attachment; filename="${found.filename}"`)
    if (length) reply.header('content-length', length)
    return reply.send(Readable.fromWeb(upstream.body as any))
  }
  http.get('/download/windows', (_req: unknown, reply: any) => serveDownload('windows', reply))
  // Apple Silicon is the default because every Mac sold since 2020 is one.
  // Intel is a query rather than a second button: asking most buyers which
  // processor they have is a question they should not have to answer.
  http.get('/download/macos', (req: any, reply: any) =>
    serveDownload(req.query?.arch === 'intel' ? 'macos-x64' : 'macos-arm64', reply))

  // The desktop updater's feed.
  //
  // electron-updater's generic provider asks for latest.yml (latest-mac.yml on
  // a Mac), then for the installer that file names, both relative to this
  // base. Pointing the app here rather than at GitHub is what lets the
  // repository go private without breaking updates for everyone already
  // running the app: GitHub's own provider needs a token for a private repo,
  // and a token shipped inside a desktop app is a token anybody can extract.
  http.get('/updates/:file', async (req: any, reply: any) => {
    const found = await resolveAsset(String(req.params?.file ?? ''))
    // 404 rather than an error page: the updater reads this, not a person,
    // and "no such file" is also the honest answer when no release exists yet.
    if (!found) return reply.code(404).type('text/plain; charset=utf-8').send('Not found')

    const yml = found.filename.endsWith('.yml')
    if (!releasesArePrivate()) return reply.redirect(302, found.url)

    const token = releaseToken()
    if (!token) {
      logger.error('RELEASES_PRIVATE is set but GITHUB_TOKEN is not — updates cannot be served.')
      return reply.code(503).type('text/plain; charset=utf-8').send('Updates unavailable')
    }

    const upstream = await fetch(found.apiUrl, {
      headers: {
        accept: 'application/octet-stream',
        authorization: `Bearer ${token}`,
        'user-agent': 'GloryCast-Updater',
      },
      redirect: 'follow',
    })
    if (!upstream.ok || !upstream.body) {
      logger.error(`Could not fetch ${found.filename}: GitHub returned ${upstream.status}`)
      return reply.code(502).type('text/plain; charset=utf-8').send('Upstream unavailable')
    }

    const length = upstream.headers.get('content-length')
    // No content-disposition: this is a feed the app reads, not a download a
    // person saves, and an attachment header on latest.yml only confuses it.
    reply.header('content-type', yml ? 'text/yaml; charset=utf-8' : 'application/octet-stream')
    if (length) reply.header('content-length', length)
    return reply.send(Readable.fromWeb(upstream.body as any))
  })

  // Marketing site at the root. Registered after /admin so the more specific
  // prefix wins, and outside setGlobalPrefix() so it is reachable at / rather
  // than /api/v1. Static files only — it touches no API surface.
  await app.register(fastifyStatic as any, {
    root: join(__dirname, '..', 'public', 'site'),
    prefix: '/',
    decorateReply: false,
  })

  app.enableCors({
    origin: (origin, callback) => {
      // The packaged desktop app loads its renderer from file://, and pages
      // served from file:// carry the literal Origin "null" per the Fetch
      // spec — there is no configurable value to add to an allow-list for
      // it. Auth here is a Bearer token, not a cookie, so allowing the null
      // origin does not expose a CSRF surface the way it would for a
      // cookie-authenticated API: a page cannot forge a token it never had.
      // The guest call page is served by this very server, so its requests
      // carry this server's own origin. Chrome sends Origin on same-origin
      // POSTs, and without this a guest clicking Join got a 500 from the
      // CORS check rather than a token. Allowing an origin that is already
      // us grants nothing that is not already same-origin.
      // Deployed, this server's own origin is its public https host, not
      // localhost — so a localhost-only list refused the very pages this
      // server serves and turned every sign-in and every guest Join into a
      // 500. Railway publishes RAILWAY_PUBLIC_DOMAIN; PUBLIC_URL covers any
      // other host.
      const publicHost = process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
      const selfOrigins = [
        `http://localhost:${port}`,
        `http://127.0.0.1:${port}`,
        ...(publicHost ? [`https://${publicHost}`, `http://${publicHost}`] : []),
        ...(process.env.PUBLIC_URL?.trim() ? [process.env.PUBLIC_URL.trim().replace(/\/$/, '')] : []),
      ]
      if (!origin || origin === 'null' || origins.includes(origin) || selfOrigins.includes(origin)) {
        callback(null, true)
      } else {
        callback(new Error('Not allowed by CORS'), false)
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })

  // ── Global middleware ──────────────────────────────────────────────────────
  app.setGlobalPrefix(prefix)
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  )
  app.useGlobalFilters(new HttpExceptionFilter())
  app.useGlobalInterceptors(new TransformInterceptor())

  // ── Swagger ────────────────────────────────────────────────────────────────
  if (swaggerOn) {
    const doc = new DocumentBuilder()
      .setTitle('GloryCast API')
      .setDescription('AI-powered worship, broadcast & webinar platform API')
      .setVersion('1.0')
      .addBearerAuth()
      .addTag('auth',         'Authentication & authorization')
      .addTag('users',        'User management')
      .addTag('churches',     'Church management')
      .addTag('streams',      'Live streaming control')
      .addTag('webinars',     'Webinar management')
      .addTag('bible',        'Bible search & references')
      .addTag('ai',           'AI scripture detection & sermon tools')
      .addTag('quiz',         'Interactive quizzes')
      .addTag('polls',        'Live polls')
      .addTag('media',        'Media assets & uploads')
      .addTag('analytics',    'Stream & engagement analytics')
      .addTag('stage-display','Stage display management')
      .build()

    const document = SwaggerModule.createDocument(app, doc)
    SwaggerModule.setup(`${prefix}/docs`, app, document, {
      swaggerOptions: { persistAuthorization: true },
    })
    logger.log(`📚 Swagger docs: http://localhost:${port}/${prefix}/docs`)
  }

  await app.listen(port, '0.0.0.0')
  logger.log(`🚀 GloryCast API running on http://localhost:${port}/${prefix}`)
  logger.log(`🌍 Environment: ${config.get('nodeEnv')}`)
}

bootstrap()
