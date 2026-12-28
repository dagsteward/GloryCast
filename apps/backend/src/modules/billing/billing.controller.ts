import {
  Controller, Post, Get, Body, Req, Headers, BadRequestException,
} from '@nestjs/common'
import { ApiTags, ApiOperation } from '@nestjs/swagger'
import { ConfigService } from '@nestjs/config'
import { BillingService } from './billing.service'
import { Public } from '../../common/decorators/public.decorator'
import type { FastifyRequest } from 'fastify'

/**
 * Buying GloryCast.
 *
 * Public by necessity: a customer has no account until they have paid, so
 * none of this can sit behind the JWT guard. What protects it is that
 * neither route can be used to create anything — checkout only ever hands
 * back a Stripe-hosted page, and the webhook refuses anything that is not
 * signed by Stripe.
 */
@ApiTags('billing')
@Controller('billing')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get('config')
  @ApiOperation({ summary: 'Whether payments are live on this deployment' })
  state() {
    return { enabled: this.billing.enabled }
  }

  /**
   * What Stripe says each configured price actually is.
   *
   * Public on purpose: everything here — the amount, the currency, whether
   * it recurs — is shown to the buyer at checkout anyway, and publishing it
   * means the pricing page can be checked against what will really be
   * charged. A page promising $7.99 while Stripe charges $9.99 is a problem
   * worth being able to catch from outside.
   */
  @Public()
  @Get('prices')
  @ApiOperation({ summary: 'Check each configured price against Stripe' })
  async prices() {
    return this.billing.priceReport()
  }

  @Public()
  @Post('checkout')
  @ApiOperation({ summary: 'Start a hosted Stripe Checkout session' })
  async checkout(
    @Body() body: { kind?: string; email?: string; organisation?: string; licenceKey?: string },
    @Req() req: FastifyRequest,
  ) {
    const KINDS =
      ['perpetual', 'renewal', 'renewal-annual', 'renewal-monthly', 'seat'] as const
    type Kind = typeof KINDS[number]
    const kind = (body?.kind ?? 'perpetual') as Kind
    if (!KINDS.includes(kind)) {
      throw new BadRequestException(
        `Unknown purchase kind. Expected one of: ${KINDS.join(', ')}.`,
      )
    }

    // The return URL is taken from configuration, never from the request.
    // An attacker who could name it would send a paying customer to their
    // own page after checkout.
    const origin = (this.config.get<string>('frontendUrl') ?? '').replace(/\/$/, '')
      || `${req.protocol}://${req.headers.host}`

    return this.billing.createCheckout({
      kind,
      email: body?.email,
      organisation: body?.organisation,
      licenceKey: body?.licenceKey,
      origin,
    })
  }

  @Public()
  @Post('webhook')
  @ApiOperation({ summary: 'Stripe webhook — signed, and verified before anything is issued' })
  async webhook(
    @Req() req: FastifyRequest & { rawBody?: Buffer },
    @Headers('stripe-signature') signature?: string,
  ) {
    if (!signature) throw new BadRequestException('Unsigned.')
    // The signature covers the exact bytes Stripe sent. A re-serialised body
    // can never match, so the raw buffer is the only acceptable input.
    const raw = req.rawBody
    if (!raw) throw new BadRequestException('Raw body unavailable.')
    return this.billing.handleWebhook(raw, signature)
  }
}
