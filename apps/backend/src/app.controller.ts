import { Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { ApiTags, ApiOperation } from '@nestjs/swagger'
import { Public } from './common/decorators/public.decorator'
import { PrismaService } from './modules/prisma/prisma.service'

@ApiTags('health')
@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Liveness: is the process up and serving?
   *
   * Deliberately touches nothing else. This is what the platform polls, and a
   * health check that fails on a database blip would restart a service that is
   * working — or block a deploy that is fine.
   */
  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Liveness — the process is up and serving' })
  health() {
    return { status: 'ok', timestamp: new Date().toISOString(), service: 'GloryCast API' }
  }

  /**
   * Readiness: can the API actually do its job?
   *
   * Liveness answering 200 while the database was unreachable is how a paused
   * database went unnoticed: every real request returned 500 while the service
   * looked healthy. This is the endpoint to check when something is wrong, and
   * the one worth pointing an uptime monitor at.
   *
   * 503 rather than 200-with-a-flag, so a monitor that only reads status codes
   * still notices.
   */
  @Public()
  @Get('health/ready')
  @ApiOperation({ summary: 'Readiness — the database is reachable' })
  async ready() {
    const started = Date.now()
    try {
      await this.prisma.$queryRaw`SELECT 1`
    } catch {
      // The message can carry the connection string, password included.
      throw new ServiceUnavailableException({
        status: 'unavailable',
        database: 'unreachable',
        hint: 'The database is down, paused, or DATABASE_URL is wrong.',
        timestamp: new Date().toISOString(),
      })
    }
    return {
      status: 'ok',
      database: 'reachable',
      latencyMs: Date.now() - started,
      timestamp: new Date().toISOString(),
    }
  }
}
