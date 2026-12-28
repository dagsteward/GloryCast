export default () => ({
  nodeEnv:   process.env.NODE_ENV   ?? 'development',
  port:      parseInt(process.env.PORT ?? '3001', 10),
  apiPrefix: process.env.API_PREFIX  ?? 'api/v1',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(','),

  // Licensing secrets are read directly by name via ConfigService rather than
  // nested, so a missing value is obvious in the logs at startup.
  LICENSE_PRIVATE_KEY: process.env.LICENSE_PRIVATE_KEY,
  PADDLE_WEBHOOK_SECRET: process.env.PADDLE_WEBHOOK_SECRET,

  database: {
    url: process.env.DATABASE_URL!,
    // Migrations only; see prisma/schema.prisma for why it must be direct.
    directUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  },

  redis: {
    url:      process.env.REDIS_URL      ?? 'redis://localhost:6390',
    password: process.env.REDIS_PASSWORD ?? undefined,
  },

  jwt: {
    secret:         process.env.JWT_SECRET!,
    expiresIn:      process.env.JWT_EXPIRES_IN      ?? '15m',
    refreshSecret:  process.env.JWT_REFRESH_SECRET!,
    refreshExpires: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
  },

  oauth: {
    google: {
      clientId:     process.env.GOOGLE_CLIENT_ID     ?? '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      callbackUrl:  process.env.GOOGLE_CALLBACK_URL  ?? 'http://localhost:3001/api/v1/auth/google/callback',
    },
    microsoft: {
      clientId:     process.env.MICROSOFT_CLIENT_ID     ?? '',
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET ?? '',
      callbackUrl:  process.env.MICROSOFT_CALLBACK_URL  ?? 'http://localhost:3001/api/v1/auth/microsoft/callback',
    },
  },

  minio: {
    endpoint:    process.env.MINIO_ENDPOINT      ?? 'localhost',
    port:        parseInt(process.env.MINIO_PORT ?? '9020', 10),
    useSsl:      process.env.MINIO_USE_SSL === 'true',
    accessKey:   process.env.MINIO_ACCESS_KEY    ?? 'glorycast',
    secretKey:   process.env.MINIO_SECRET_KEY    ?? 'glorycast_secret',
    bucketMedia:       process.env.MINIO_BUCKET_MEDIA       ?? 'glorycast-media',
    bucketRecordings:  process.env.MINIO_BUCKET_RECORDINGS  ?? 'glorycast-recordings',
    publicUrl:   process.env.MINIO_PUBLIC_URL    ?? 'http://localhost:9020',
  },

  aiService: {
    url:         process.env.AI_SERVICE_URL  ?? 'http://localhost:3002',
    ollamaUrl:   process.env.OLLAMA_URL      ?? 'http://localhost:11434',
    ollamaModel: process.env.OLLAMA_MODEL    ?? 'llama3.2:3b',
    whisperModel: process.env.WHISPER_MODEL  ?? 'base.en',
    whisperLang:  process.env.WHISPER_LANGUAGE ?? 'en',
  },

  streamService: {
    url:      process.env.STREAM_SERVICE_URL ?? 'http://localhost:3003',
    rtmpUrl:  process.env.RTMP_SERVER_URL   ?? 'rtmp://localhost:1935',
    srtUrl:   process.env.SRT_SERVER_URL    ?? 'srt://localhost:4000',
  },

  livekit: {
    url:       process.env.LIVEKIT_URL        ?? 'ws://localhost:7880',
    apiKey:    process.env.LIVEKIT_API_KEY    ?? 'devkey',
    // Matches infrastructure/docker/docker-compose.yml. A mismatch here
    // fails token auth with nothing in the logs to explain it.
    apiSecret: process.env.LIVEKIT_API_SECRET ?? 'devsecret',
  },

  stripe: {
    secretKey:     process.env.STRIPE_SECRET_KEY     ?? '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    // The perpetual licence, and the optional yearly renewal that keeps a
    // customer eligible for updates. Left empty, checkout refuses rather
    // than charging for a price nobody configured.
    pricePerpetual: process.env.STRIPE_PRICE_PERPETUAL ?? '',
    priceRenewal:
      process.env.STRIPE_PRICE_RENEWAL_ONCE
      ?? process.env.STRIPE_PRICE_RENEWAL
      ?? '',
    // The same update eligibility paid monthly instead of yearly. This one
    // must be a RECURRING price in Stripe; the other two must not be.
    priceRenewalMonthly: process.env.STRIPE_PRICE_RENEWAL_MONTHLY ?? '',
    // The same twelve months charged automatically once a year. Must be a
    // RECURRING yearly price; STRIPE_PRICE_RENEWAL must not be.
    priceRenewalAnnual: process.env.STRIPE_PRICE_RENEWAL_ANNUAL ?? '',
    // One extra machine, bought outright like the licence itself. Must be a
    // one-time price; the buyer chooses how many at checkout.
    priceSeat: process.env.STRIPE_PRICE_SEAT ?? '',
    /** Seats a perpetual licence grants, and its term before renewal. */
    seats:    parseInt(process.env.STRIPE_LICENCE_SEATS ?? '2', 10),
    termDays: parseInt(process.env.STRIPE_LICENCE_DAYS  ?? '365', 10),
    // Deliberately longer than any month. A 28-day term would leave a
    // February subscriber briefly ineligible between payments, and nobody
    // would thank us for the arithmetic being technically correct.
    termDaysMonthly: parseInt(process.env.STRIPE_LICENCE_DAYS_MONTHLY ?? '32', 10),
    // Same reasoning a year out: Stripe charges on the anniversary, and a
    // term of exactly 365 days would lapse in the hours before it does.
    termDaysAnnual: parseInt(process.env.STRIPE_LICENCE_DAYS_ANNUAL ?? '370', 10),
  },

  throttle: {
    ttl:   parseInt(process.env.THROTTLE_TTL   ?? '60',  10),
    limit: parseInt(process.env.THROTTLE_LIMIT ?? '100', 10),
  },

  swagger: {
    enabled: process.env.SWAGGER_ENABLED !== 'false',
  },

  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:5173',
})
