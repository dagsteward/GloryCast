import { Module }         from '@nestjs/common'
import { CallController } from './call.controller'
import { CallService }    from './call.service'
import { LicensingModule } from '../licensing/licensing.module'

@Module({
  // The desktop app authorises with its licence rather than an account.
  imports:     [LicensingModule],
  controllers: [CallController],
  providers:   [CallService],
  exports:     [CallService],
})
export class CallModule {}
