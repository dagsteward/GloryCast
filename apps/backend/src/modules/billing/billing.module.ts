import { Module } from '@nestjs/common'
import { BillingController } from './billing.controller'
import { BillingService } from './billing.service'
import { LicensingModule } from '../licensing/licensing.module'
import { MailModule } from '../mail/mail.module'

@Module({
  imports:     [LicensingModule, MailModule],
  controllers: [BillingController],
  providers:   [BillingService],
  exports:     [BillingService],
})
export class BillingModule {}
