/**
 * Provision the platform owner from the environment.
 *
 * A fresh database has no SUPER_ADMIN: the seed creates a demo church admin
 * and a producer, and nothing else. So a brand-new deployment comes up with a
 * business console nobody can sign in to and no way to issue a licence —
 * including the licence the operator needs to activate their own studio.
 *
 * This runs on every boot and is idempotent. It reads:
 *
 *   SUPER_ADMIN_EMAIL      required, or this does nothing at all
 *   SUPER_ADMIN_PASSWORD   required when creating; ignored for an existing user
 *   SUPER_ADMIN_NAME       optional, "First Last", defaults to "Platform Owner"
 *
 * The password is set only when the account is created. If the account is
 * already there, the password is left alone and only the role is raised —
 * otherwise every restart would silently undo a password the owner had
 * changed in the app, and a leaked env var would stay a live credential.
 *
 * Role lives on ChurchMember, not User, so the owner needs a membership for
 * the JWT to carry SUPER_ADMIN. It attaches to their existing default
 * membership, else the first church, else creates a platform-owner church.
 *
 * Failures are reported without the error body: it can carry the connection
 * string, password included.
 */
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

const say = (m) => console.log(`[provision] ${m}`)

const email = (process.env.SUPER_ADMIN_EMAIL ?? '').trim().toLowerCase()
if (!email) process.exit(0)

const password = process.env.SUPER_ADMIN_PASSWORD ?? ''
const [firstName = 'Platform', ...rest] = (process.env.SUPER_ADMIN_NAME ?? 'Platform Owner').trim().split(/\s+/)
const lastName = rest.join(' ') || 'Owner'

const prisma = new PrismaClient()

try {
  let user = await prisma.user.findUnique({ where: { email } })

  if (!user) {
    if (password.length < 12) {
      say('SUPER_ADMIN_PASSWORD is missing or under 12 characters — not creating the owner account')
      process.exit(0)
    }
    user = await prisma.user.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(password, 12),
        firstName,
        lastName,
        emailVerified: true,
      },
    })
    say(`created owner account ${email}`)
  }

  // Role lives on the membership, so the owner needs one.
  const existing = await prisma.churchMember.findFirst({
    where: { userId: user.id },
    orderBy: { isDefault: 'desc' },
  })

  if (existing) {
    if (existing.role === 'SUPER_ADMIN') {
      say(`${email} is already the platform owner`)
    } else {
      await prisma.churchMember.update({
        where: { id: existing.id },
        data: { role: 'SUPER_ADMIN', isDefault: true },
      })
      say(`raised ${email} to SUPER_ADMIN`)
    }
  } else {
    const church =
      (await prisma.church.findFirst({ orderBy: { createdAt: 'asc' } })) ??
      (await prisma.church.create({
        data: { name: 'Platform', slug: 'platform' },
      }))
    await prisma.churchMember.create({
      data: { userId: user.id, churchId: church.id, role: 'SUPER_ADMIN', isDefault: true },
    })
    say(`made ${email} SUPER_ADMIN on ${church.slug}`)
  }
} catch {
  say('could not provision the owner account — the API is still up')
} finally {
  await prisma.$disconnect().catch(() => {})
}
