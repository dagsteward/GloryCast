/**
 * Prints `empty`, `seeded`, or nothing at all.
 *
 * Used by start.mjs to decide whether a freshly provisioned database needs its
 * demo data. Kept as its own file so the answer comes from Prisma — the same
 * client the application uses — rather than from parsing the output of a CLI
 * that is not designed to return rows.
 *
 * Says nothing on failure rather than guessing: start.mjs then leaves the
 * database alone, which is the safe way to be wrong.
 */
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient({ log: [] })

try {
  const users = await prisma.user.count()
  process.stdout.write(users === 0 ? 'empty' : 'seeded')
} catch {
  // Deliberately silent: the error can carry the connection string.
} finally {
  await prisma.$disconnect()
}
