import { Controller, Post, Get, Delete, Body, Param, NotFoundException, BadRequestException } from '@nestjs/common'
import { IngestService, type OpenIngestOptions } from './ingest.service'

@Controller('ingest')
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  /** Reserve a stream and get the socket URL the browser should open. */
  @Post()
  open(@Body() body: OpenIngestOptions) {
    try {
      const s = this.ingest.open(body)
      return {
        id: s.id,
        token: s.token,
        socketPath: `/ingest?token=${encodeURIComponent(s.token)}`,
        width: s.width, height: s.height, fps: s.fps,
        videoBitrate: s.videoBitrate, audioBitrate: s.audioBitrate,
      }
    } catch (e) {
      throw new BadRequestException((e as Error).message)
    }
  }

  @Get(':id')
  status(@Param('id') id: string) {
    const s = this.ingest.get(id)
    if (!s) throw new NotFoundException('No such stream.')
    return {
      id: s.id, state: s.state, error: s.error,
      startedAt: s.startedAt, bytesIn: s.bytesIn, dropped: s.dropped,
      destinations: s.destinations.map(d => ({ id: d.id, name: d.name })),
    }
  }

  @Delete(':id')
  async stop(@Param('id') id: string) {
    const s = this.ingest.get(id)
    if (!s) throw new NotFoundException('No such stream.')
    await this.ingest.stop(s)
    return { ok: true }
  }
}
