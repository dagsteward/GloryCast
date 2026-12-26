import { Module } from '@nestjs/common'
import { IngestService }    from './ingest.service'
import { IngestGateway }    from './ingest.gateway'
import { IngestController } from './ingest.controller'

@Module({
  controllers: [IngestController],
  providers:   [IngestService, IngestGateway],
  exports:     [IngestService, IngestGateway],
})
export class IngestModule {}
