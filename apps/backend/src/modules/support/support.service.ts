import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import { TicketStatus } from '@prisma/client'
import { randomBytes } from 'node:crypto'
import { PrismaService } from '../prisma/prisma.service'
import { MailService } from '../mail/mail.service'

/**
 * Customer support.
 *
 * Tickets belong to an email address rather than a user account. Most people
 * writing in bought a perpetual licence and never made an account, and the
 * ones in real trouble are the least able to sign in to ask for help.
 */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** A short code a customer can quote on the phone: GC-4F2A9C. */
  private reference(): string {
    return 'GC-' + randomBytes(3).toString('hex').toUpperCase()
  }

  async open(input: {
    email: string
    name?: string
    organisation?: string
    subject: string
    body: string
    licenseKey?: string
    appVersion?: string
    platform?: string
  }) {
    const ticket = await this.prisma.supportTicket.create({
      data: {
        reference: this.reference(),
        email: input.email.trim().toLowerCase(),
        name: input.name?.trim() || null,
        organisation: input.organisation?.trim() || null,
        subject: input.subject.trim().slice(0, 200),
        licenseKey: input.licenseKey?.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || null,
        appVersion: input.appVersion?.trim() || null,
        platform: input.platform?.trim() || null,
        messages: {
          create: { fromStaff: false, authorName: input.name?.trim() || null, body: input.body },
        },
      },
    })

    // Acknowledge immediately. Someone whose service is broken needs to know
    // the message arrived, and the reference gives them something to quote.
    const sent = await this.mail.sendSupportAck({
      to: ticket.email,
      reference: ticket.reference,
      subject: ticket.subject,
    })
    if (!sent) {
      this.logger.warn(`Ticket ${ticket.reference} opened but the acknowledgement did not send`)
    }

    this.logger.log(`Support ticket ${ticket.reference} from ${ticket.email}`)
    return { reference: ticket.reference }
  }

  async list(params: { status?: TicketStatus; query?: string }) {
    const where: Record<string, unknown> = {}
    if (params.status) where.status = params.status
    if (params.query) {
      const q = params.query.trim()
      where.OR = [
        { email: { contains: q, mode: 'insensitive' } },
        { subject: { contains: q, mode: 'insensitive' } },
        { organisation: { contains: q, mode: 'insensitive' } },
        { reference: { contains: q.toUpperCase() } },
      ]
    }
    return this.prisma.supportTicket.findMany({
      where,
      // Oldest waiting first. A console that sorts newest-first quietly
      // buries the person who has been waiting longest, which is exactly
      // the person you most need to answer.
      orderBy: [{ status: 'asc' }, { lastReplyAt: 'asc' }],
      take: 200,
      select: {
        id: true, reference: true, email: true, name: true, organisation: true,
        subject: true, status: true, createdAt: true, lastReplyAt: true,
        _count: { select: { messages: true } },
      },
    })
  }

  async get(reference: string) {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { reference: reference.toUpperCase() },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    })
    if (!ticket) throw new NotFoundException('No ticket with that reference.')
    return ticket
  }

  /** Reply to a customer, and send it. */
  async reply(reference: string, body: string, authorName?: string) {
    const ticket = await this.get(reference)

    const sent = await this.mail.sendSupportReply({
      to: ticket.email,
      reference: ticket.reference,
      subject: ticket.subject,
      body,
    })

    await this.prisma.$transaction([
      this.prisma.supportMessage.create({
        data: { ticketId: ticket.id, fromStaff: true, authorName: authorName ?? null, body, emailed: sent },
      }),
      this.prisma.supportTicket.update({
        where: { id: ticket.id },
        // Answered, so it is the customer's turn — unless it was closed, in
        // which case replying reopens it rather than silently resurrecting
        // a conversation nobody is watching.
        data: { status: TicketStatus.WAITING, lastReplyAt: new Date() },
      }),
    ])

    if (!sent) {
      this.logger.error(
        `Reply on ${ticket.reference} was saved but NOT emailed to ${ticket.email}.`,
      )
    }
    return { sent }
  }

  async setStatus(reference: string, status: TicketStatus) {
    const ticket = await this.get(reference)
    await this.prisma.supportTicket.update({ where: { id: ticket.id }, data: { status } })
    return { ok: true }
  }

  /** Counts for the console's tile row. */
  async counts() {
    const rows = await this.prisma.supportTicket.groupBy({ by: ['status'], _count: true })
    const counts = Object.fromEntries(
      Object.values(TicketStatus).map(s => [s, 0]),
    ) as Record<TicketStatus, number>
    for (const r of rows) counts[r.status] = r._count

    // How long the person waiting longest has waited. One number that says
    // whether support is actually being kept up with.
    const oldest = await this.prisma.supportTicket.findFirst({
      where: { status: TicketStatus.OPEN },
      orderBy: { lastReplyAt: 'asc' },
      select: { lastReplyAt: true },
    })
    return {
      counts,
      oldestOpenHours: oldest
        ? Math.floor((Date.now() - oldest.lastReplyAt.getTime()) / 3600000)
        : 0,
    }
  }
}
