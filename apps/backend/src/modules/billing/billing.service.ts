import { Injectable, Logger, BadRequestException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import Stripe from 'stripe'
import { LicenseStatus } from '@prisma/client'
import { LicensingService } from '../licensing/licensing.service'
import { MailService } from '../mail/mail.service'

/**
 * Taking money, and turning a payment into a licence.
 *
 * The model is perpetual: one payment buys a licence that does not stop
 * working, and an optional yearly renewal keeps the customer eligible for
 * updates. That is the shape this market already understands, and it suits
 * a product that runs on the customer's own machine — a lapsed card should
 * never be able to take a live service off air.
 *
 * Stripe is the only thing that ever sees a card. Nothing here stores or
 * forwards payment details, and the server never receives them.
 */
/**
 * How many extra machines a completed checkout paid for.
 *
 * Counts only lines at the seat price: a session also carries the licence
 * itself, and may carry anything else sold alongside it.
 *
 * Stripe omits `quantity` for some line types rather than sending zero, so a
 * missing quantity counts as none. The alternative — treating it as one —
 * would invent a machine nobody paid for, and silently granting entitlement
 * is worse than withholding it, because only one of the two gets reported.
 */
export function countExtraSeats(
  items: ReadonlyArray<{ price?: { id?: string } | null; quantity?: number | null }>,
  seatPriceId: string,
): number {
  if (!seatPriceId) return 0
  let n = 0
  for (const item of items) {
    if (item.price?.id !== seatPriceId) continue
    const q = item.quantity
    if (typeof q === 'number' && Number.isFinite(q) && q > 0) n += Math.floor(q)
  }
  return n
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name)
  private readonly stripe: Stripe | null

  constructor(
    private readonly config: ConfigService,
    private readonly licensing: LicensingService,
    private readonly mail: MailService,
  ) {
    const key = this.config.get<string>('stripe.secretKey') ?? ''
    // A deployment without Stripe configured must still boot. Checkout then
    // refuses with a clear message instead of the whole API failing to start.
    this.stripe = key ? new Stripe(key) : null
    if (!this.stripe) this.logger.warn('Stripe is not configured; checkout is disabled')
  }

  get enabled(): boolean { return this.stripe !== null }

  private client(): Stripe {
    if (!this.stripe) {
      throw new BadRequestException('Payments are not configured on this deployment.')
    }
    return this.stripe
  }

  /**
   * What each configured price actually is, according to Stripe.
   *
   * A price ID in an environment variable says nothing about the price's
   * shape, and the shape is what decides whether checkout works: Stripe
   * refuses a recurring price in payment mode and a one-time price in
   * subscription mode. Both failures happen at session creation — in front
   * of a customer who has already decided to pay, with the error visible
   * to them and not to us.
   *
   * So the shapes are checked here, where finding a mistake costs nothing.
   */
  async priceReport(): Promise<{
    enabled: boolean
    prices: Record<string, unknown>
    problems: string[]
    /** The currency licences are sold in; every price must be sellable in it. */
    currency: string | null
  }> {
    const problems: string[] = []
    const currencies: Record<string, { base: string; also: string[] }> = {}
    const prices: Record<string, unknown> = {}
    if (!this.stripe) {
      return { enabled: false, prices, problems: ['Stripe is not configured.'], currency: null }
    }

    // The mode each kind is sold in, and therefore the shape it needs.
    const wanted: Array<[string, string | undefined, 'once' | 'month' | 'year']> = [
      ['perpetual', this.config.get<string>('stripe.pricePerpetual'), 'once'],
      ['renewal', this.config.get<string>('stripe.priceRenewal'), 'once'],
      ['renewal-annual', this.config.get<string>('stripe.priceRenewalAnnual'), 'year'],
      ['renewal-monthly', this.config.get<string>('stripe.priceRenewalMonthly'), 'month'],
      ['seat', this.config.get<string>('stripe.priceSeat'), 'once'],
    ]

    for (const [kind, id, shape] of wanted) {
      const mustRecur = shape !== 'once'
      if (!id) {
        prices[kind] = { configured: false }
        problems.push(`${kind}: no price is configured, so it cannot be bought.`)
        continue
      }
      try {
        const price = await this.stripe.prices.retrieve(id, { expand: ['currency_options'] })
        const recurs = Boolean(price.recurring)
        prices[kind] = {
          configured: true,
          // The tail of the id, so a variable that did not change is
          // obvious from outside. Useless alone: a price id does nothing
          // without the secret key.
          id: '…' + id.slice(-6),
          active: price.active,
          amount: price.unit_amount,
          currency: price.currency,
          recurring: recurs,
          interval: price.recurring?.interval ?? null,
        }
        if (recurs !== mustRecur) {
          problems.push(
            mustRecur
              ? `${kind}: this price is one-time, but it is sold as a subscription. `
                + 'Checkout will fail. Create a recurring monthly price instead.'
              : `${kind}: this price is recurring, but it is sold as a single `
                + 'payment. Checkout will fail. Create a one-time price instead.',
          )
        }
        if (mustRecur && recurs && price.recurring?.interval !== shape) {
          problems.push(
            `${kind}: bills every ${price.recurring?.interval}, not every ${shape}.`,
          )
        }
        if (!price.active) {
          problems.push(`${kind}: this price is archived in Stripe and will be refused.`)
        }
        currencies[kind] = {
          base: price.currency,
          also: Object.keys(price.currency_options ?? {}),
        }
      } catch (e) {
        // The detail goes to the log, not to an anonymous caller.
        this.logger.error(`Price ${kind} (${id}) could not be read: ${e instanceof Error ? e.message : e}`)
        prices[kind] = { configured: true, readable: false }
        problems.push(`${kind}: Stripe does not recognise this price id.`)
      }
    }
    // Every price has to be sellable in the currency the licence is sold in.
    // A price in another currency is not merely odd: an optional item in a
    // currency the session does not use is refused outright, which takes the
    // whole checkout down with a 500. That is how the extra-machine add-on
    // broke, and the amount still read as "99" in every report, because the
    // number was right and only the currency was wrong.
    const base = currencies['perpetual']?.base
    if (base) {
      for (const [kind, c] of Object.entries(currencies)) {
        if (kind === 'perpetual') continue
        if (c.base === base || c.also.includes(base)) continue
        problems.push(
          `${kind}: priced in ${c.base.toUpperCase()}, but licences are sold in `
          + `${base.toUpperCase()}. Give this price a ${base.toUpperCase()} amount, `
          + 'or checkout will be refused.',
        )
      }
    }

    return { enabled: this.enabled, prices, problems, currency: base ?? null }
  }

  /** Hosted Checkout for the perpetual licence, or for a renewal. */
  async createCheckout(input: {
    kind: 'perpetual' | 'renewal' | 'renewal-annual' | 'renewal-monthly' | 'seat'
    email?: string
    organisation?: string
    /** Renewals name the licence being extended. */
    licenceKey?: string
    origin: string
  }): Promise<{ url: string }> {
    const stripe = this.client()

    // Where Stripe sends the customer back to. FRONTEND_URL defaults to
    // localhost for development, and a deployment that forgets to set it
    // sends every paying customer to a dead page on their own machine:
    // they have been charged, the page will not load, and nothing tells
    // them the payment worked. Refuse to take the money instead.
    if (!input.origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(input.origin)) {
      this.logger.error(
        `Refusing checkout: FRONTEND_URL is "${input.origin}". Customers would be ` +
        'returned to a page that does not exist. Set it to the public site URL.',
      )
      throw new BadRequestException(
        'Checkout is misconfigured on this deployment. Please contact support — do not retry.',
      )
    }

    const PRICE_FOR: Record<string, string> = {
      'perpetual': 'stripe.pricePerpetual',
      'renewal': 'stripe.priceRenewal',
      'renewal-annual': 'stripe.priceRenewalAnnual',
      'renewal-monthly': 'stripe.priceRenewalMonthly',
      'seat': 'stripe.priceSeat',
    }
    const price = this.config.get<string>(PRICE_FOR[input.kind])
    if (!price) {
      throw new BadRequestException('That product is not on sale yet.')
    }
    // Renewals and extra machines both act on a licence that already
    // exists, so both need to name one.
    const isRenewal = input.kind.startsWith('renewal') || input.kind === 'seat'
    // The two that keep charging until cancelled.
    const isSubscription =
      input.kind === 'renewal-monthly' || input.kind === 'renewal-annual'
    if (isRenewal && !input.licenceKey) {
      throw new BadRequestException(
        input.kind === 'seat'
          ? 'Adding machines needs the licence they are being added to.'
          : 'A renewal needs the licence it is renewing.',
      )
    }
    // Check the licence exists BEFORE taking the money. Otherwise a typo in
    // the key charges the customer and extends nothing, and the only trace
    // is a line in a log nobody is reading.
    if (isRenewal) {
      const licence = await this.licensing.lookup(input.licenceKey!)
      if (!licence) {
        throw new BadRequestException(
          input.kind === 'seat'
            ? 'That licence key was not recognised, so there is nothing to add machines to.'
            : 'That licence key was not recognised, so there is nothing to renew.',
        )
      }
    }

    // Offered alongside the licence, not required for it: without a seat
    // price configured the add-on is simply absent rather than broken.
    const seatPrice = this.config.get<string>('stripe.priceSeat')

    const session = await stripe.checkout.sessions.create({
      mode: isSubscription ? 'subscription' : 'payment',
      line_items: [{
        price,
        quantity: 1,
        ...(input.kind === 'seat'
          ? { adjustable_quantity: { enabled: true, minimum: 1, maximum: 20 } }
          : {}),
      }],
      customer_email: input.email || undefined,
      // Stripe collects the organisation so the licence is issued in the
      // buyer's name rather than whatever they typed on our page.
      custom_fields: input.kind === 'perpetual'
        ? [{
            key: 'organisation',
            label: { type: 'custom', custom: 'Organisation or channel name' },
            type: 'text',
            optional: false,
          }]
        : undefined,
      metadata: {
        kind: input.kind,
        licenceKey: input.licenceKey ?? '',
        organisation: input.organisation ?? '',
      },
      // VAT is calculated and collected by Stripe from the buyer's
      // location. Selling software to UK and EU buyers creates a VAT
      // obligation whether or not it is collected, and unpaid liability
      // accrues quietly against revenue that has already been spent.
      //
      // Stripe Tax needs an address to decide the rate, so Checkout must
      // ask for one.
      ...(input.kind === 'perpetual' && seatPrice
        ? {
            optional_items: [{
              price: seatPrice,
              quantity: 1,
              adjustable_quantity: { enabled: true, minimum: 1, maximum: 20 },
            }],
          }
        : {}),
      custom_text: {
        submit: {
          message:
            input.kind === 'perpetual'
              ? 'This is a one-time payment. Your licence never expires and the software '
                + 'keeps working for good. It includes twelve months of new versions; after '
                + 'that, staying up to date costs $79 a year or $7.99 a month and is entirely '
                + 'optional — nothing stops working if you never renew.'
              : input.kind === 'seat'
                ? 'Machines are added to your existing licence. They do not expire, and there '
                  + 'is nothing further to pay for them.'
                : 'This extends your eligibility for new versions. Your licence never expires '
                  + 'and the version you already have keeps working either way.',
        },
      },
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      success_url: `${input.origin}/thank-you.html?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${input.origin}/pricing.html`,
    })

    if (!session.url) throw new BadRequestException('Stripe did not return a checkout page.')
    return { url: session.url }
  }

  /**
   * Verify and apply a webhook.
   *
   * Signature verification is not optional: without it, anyone who finds the
   * endpoint can mint themselves a licence by posting a fake event.
   */
  async handleWebhook(rawBody: Buffer | string, signature: string): Promise<{ received: true }> {
    const stripe = this.client()
    const secret = this.config.get<string>('stripe.webhookSecret') ?? ''
    if (!secret) throw new BadRequestException('Webhooks are not configured.')

    let event: Stripe.Event
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, secret)
    } catch (e) {
      this.logger.warn(`Rejected a webhook with a bad signature: ${(e as Error).message}`)
      throw new BadRequestException('Signature check failed.')
    }

    switch (event.type) {
      case 'checkout.session.completed':
        await this.fulfil(event.data.object)
        break

      // Bank debits and other delayed methods complete the session before
      // the money has actually moved: the session above arrives "unpaid"
      // and is correctly skipped. Without this case the payment later
      // succeeds and nothing is ever issued — a sale lost in silence.
      case 'checkout.session.async_payment_succeeded':
        await this.fulfil(event.data.object)
        break

      case 'checkout.session.async_payment_failed':
        this.logger.warn(
          `Delayed payment failed for session ${event.data.object.id}; nothing issued`,
        )
        break

      // Money going back out. Without these a customer can pay, take the
      // key, reverse the charge and keep the software for good.
      // Months two onward. Stripe sends this for the first payment too, which
      // checkout.session.completed has already handled — so only a genuine
      // cycle renewal is acted on here. Without that check the first month
      // would be credited twice.
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice
        if (invoice.billing_reason !== 'subscription_cycle') {
          this.logger.log(`Invoice ${invoice.id}: ${invoice.billing_reason}; already handled`)
          break
        }
        const invSub = (invoice as unknown as { subscription?: string | { id: string } }).subscription
        const subId = typeof invSub === 'string' ? invSub : invSub?.id
        if (!subId) {
          this.logger.error(`Invoice ${invoice.id} names no subscription`)
          break
        }
        // The invoice says what was billed. Taking the term from the line
        // item rather than assuming monthly is what lets one handler serve
        // both subscriptions — and stops a yearly renewal being credited
        // with a month.
        const line = (invoice as unknown as {
          lines?: { data?: Array<{ price?: { recurring?: { interval?: string } } }> }
        }).lines?.data?.[0]
        const interval = line?.price?.recurring?.interval
        const term = interval === 'year'
          ? this.config.get<number>('stripe.termDaysAnnual') ?? 370
          : this.config.get<number>('stripe.termDaysMonthly') ?? 32
        if (interval !== 'year' && interval !== 'month') {
          this.logger.warn(`Invoice ${invoice.id} bills every ${interval}; treating as monthly`)
        }
        await this.licensing.renew(subId, term)
        this.logger.log(`Renewal paid for subscription ${subId}, ${term} days`)
        break
      }

      case 'charge.dispute.created':
        await this.reverse(event.data.object.charge, 'disputed', 'Chargeback opened with the bank')
        break

      case 'charge.refunded':
        if (event.data.object.amount_refunded >= event.data.object.amount) {
          await this.reverse(event.data.object.id, 'refunded', 'Payment refunded in full')
        } else {
          // A partial refund is usually a goodwill gesture, not a reversal
          // of the sale. Taking the licence away would be the wrong answer.
          this.logger.log(`Partial refund on ${event.data.object.id}; licence left alone`)
        }
        break

      default:
        // Acknowledged rather than erroring, so Stripe does not retry
        // events we simply do not act on.
        break
    }
    return { received: true }
  }

  /**
   * Revoke the licence sold in a payment that has been reversed.
   *
   * A dispute names a charge, not a licence, so the charge has to be walked
   * back to the Checkout session the licence was issued against.
   */
  private async reverse(
    chargeId: string | Stripe.Charge,
    kind: 'disputed' | 'refunded',
    note: string,
  ): Promise<void> {
    const stripe = this.client()
    const id = typeof chargeId === 'string' ? chargeId : chargeId.id

    try {
      const charge = await stripe.charges.retrieve(id)
      const pi = typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : charge.payment_intent?.id
      if (!pi) {
        this.logger.error(`${kind}: charge ${id} has no payment intent; cannot find the licence`)
        return
      }

      const sessions = await stripe.checkout.sessions.list({ payment_intent: pi, limit: 1 })
      const session = sessions.data[0]
      if (!session) {
        this.logger.error(`${kind}: no checkout session for payment ${pi}; nothing revoked`)
        return
      }

      const licence = await this.licensing.findByProviderRef(session.id)
      if (!licence) {
        this.logger.warn(`${kind}: session ${session.id} sold no licence; nothing to revoke`)
        return
      }

      await this.licensing.setStatus(session.id, LicenseStatus.REVOKED, note)
      // Loud, because this is money leaving and a customer who will shortly
      // find their software has stopped. If the dispute was filed in error
      // it can be reactivated from the console in one click.
      this.logger.error(
        `REVOKED ${licence.key} (${licence.organisation}, ${licence.email}) — ${note}`,
      )
    } catch (e) {
      // Never throw: a failure here must not make Stripe retry the event
      // forever. The log is the recovery path.
      this.logger.error(
        `${kind}: could not revoke against charge ${id}: ${e instanceof Error ? e.message : e}`,
      )
    }
  }

  private async fulfil(session: Stripe.Checkout.Session): Promise<void> {
    if (session.payment_status !== 'paid') {
      this.logger.warn(`Session ${session.id} completed without payment; nothing issued`)
      return
    }

    const kind = session.metadata?.kind ?? 'perpetual'
    const email = session.customer_details?.email ?? session.customer_email ?? ''

    if (kind === 'seat') {
      const key = session.metadata?.licenceKey ?? ''
      if (!key) { this.logger.error(`Seat purchase ${session.id} names no licence`); return }

      let machines = 0
      try {
        const stripe = this.client()
        const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 1 })
        machines = items.data[0]?.quantity ?? 0
      } catch (e) {
        this.logger.error(
          `Seat purchase ${session.id}: could not read the quantity `
          + `(${e instanceof Error ? e.message : e}). Nothing added.`,
        )
        return
      }
      if (machines < 1) {
        // Guessing 1 would be the wrong instinct: someone who bought five
        // machines would get one, and would have to notice and complain.
        this.logger.error(`Seat purchase ${session.id} has no quantity; nothing added`)
        return
      }

      await this.licensing.addSeatsByKey(key, machines, session.id)
      this.logger.log(`Added ${machines} machine(s) to ${key} from session ${session.id}`)
      return
    }

    if (kind.startsWith('renewal')) {
      const key = session.metadata?.licenceKey ?? ''
      if (!key) { this.logger.error(`Renewal ${session.id} names no licence`); return }

      if (kind === 'renewal-monthly' || kind === 'renewal-annual') {
        // The subscription id has to be stored now. Every later invoice names
        // only the subscription, so without this the second month has no way
        // to find the licence it paid for.
        const subId = typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription?.id
        if (!subId) {
          this.logger.error(`Monthly renewal ${session.id} has no subscription`)
          return
        }
        const term = kind === 'renewal-annual'
          ? this.config.get<number>('stripe.termDaysAnnual') ?? 370
          : this.config.get<number>('stripe.termDaysMonthly') ?? 32
        await this.licensing.extendByKey(key, term, subId)
        this.logger.log(`Renewed ${key} by subscription ${subId}, ${term} days`)
        return
      }

      await this.licensing.extendByKey(key, this.config.get<number>('stripe.termDays') ?? 365)
      this.logger.log(`Renewed ${key} from session ${session.id}`)
      return
    }

    if (!email) { this.logger.error(`Session ${session.id} has no email; cannot issue`); return }

    // Stripe retries until it gets a 2xx and can deliver the same event
    // twice in normal operation. One payment must produce one licence.
    if (await this.licensing.issuedFor(session.id)) {
      this.logger.log(`Session ${session.id} already issued; ignoring the repeat`)
      return
    }

    const custom = session.custom_fields?.find(f => f.key === 'organisation')
    const organisation =
      custom?.text?.value ||
      session.metadata?.organisation ||
      session.customer_details?.name ||
      email

    const base = this.config.get<number>('stripe.seats') ?? 2
    let extra = 0
    const seatPriceId = this.config.get<string>('stripe.priceSeat')
    if (seatPriceId) {
      try {
        const items = await this.client()
          .checkout.sessions.listLineItems(session.id, { limit: 20 })
        extra = countExtraSeats(items.data, seatPriceId)
      } catch (e) {
        // Issue the licence regardless — withholding it over an unreadable
        // add-on would be the worse failure — but say so loudly, because
        // someone has paid for machines they have not been given.
        this.logger.error(
          `Session ${session.id}: could not read add-ons `
          + `(${e instanceof Error ? e.message : e}). Issuing with ${base} seats; `
          + 'CHECK whether extra machines were paid for.',
        )
      }
    }
    if (extra > 0) {
      this.logger.log(`Session ${session.id} included ${extra} extra machine(s)`)
    }

    const result = await this.licensing.issue({
      organisation,
      email,
      seats:    base + extra,
      termDays: this.config.get<number>('stripe.termDays') ?? 365,
      provider: 'stripe',
      providerCustomerId: typeof session.customer === 'string' ? session.customer : undefined,
      // The session id is unique in the database, so a duplicate delivery
      // that races the check above is still refused by the constraint.
      providerSubscriptionId: session.id,
    })
    this.logger.log(`Issued ${result.key} to ${organisation} from session ${session.id}`)

    // A key that exists only in our database is worthless to someone who
    // has just paid. sendLicenseKey never throws and returns false on
    // failure, so a mail outage cannot make Stripe retry a payment we have
    // already fulfilled — which would be far worse than a late email.
    const sent = await this.mail.sendLicenseKey({
      to: email,
      organisation,
      key: result.key,
      expiresAt: result.expiresAt,
      seats: result.seats,
      perpetual: true,
    })
    if (!sent) {
      // Loud, because someone is now waiting for an email that is not
      // coming, and the console is where you go to resend it.
      this.logger.error(
        `PAID BUT NOT EMAILED: ${result.key} for ${email}. ` +
        'Resend it from the business console.',
      )
    }
  }
}
