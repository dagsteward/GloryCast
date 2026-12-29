import { describe, it, expect } from 'vitest'
import { countExtraSeats } from './billing.service'

/**
 * How many machines someone is given for their money.
 *
 * This was written after the add-on took the whole checkout down with a
 * 500 and the health check reported no problems, so the bar here is that
 * every way of getting the number wrong fails loudly in a test rather than
 * quietly on someone's licence.
 */

const SEAT = 'price_seat'
const item = (id: string, quantity: number | null | undefined) =>
  ({ price: { id }, quantity })

describe('countExtraSeats', () => {
  it('finds nothing when only the licence was bought', () => {
    expect(countExtraSeats([item('price_perpetual', 1)], SEAT)).toBe(0)
  })

  it('counts a single added machine', () => {
    expect(countExtraSeats([item('price_perpetual', 1), item(SEAT, 1)], SEAT)).toBe(1)
  })

  it('counts several, which is the case that costs real money to get wrong', () => {
    expect(countExtraSeats([item('price_perpetual', 1), item(SEAT, 5)], SEAT)).toBe(5)
  })

  it('adds up separate lines at the seat price', () => {
    expect(countExtraSeats([item(SEAT, 2), item(SEAT, 3)], SEAT)).toBe(5)
  })

  it('ignores everything that is not the seat price', () => {
    const items = [item('price_perpetual', 1), item('price_renewal', 9), item(SEAT, 2)]
    expect(countExtraSeats(items, SEAT)).toBe(2)
  })

  // Stripe omits quantity for some line types rather than sending zero.
  // Treating that as one would invent a machine nobody paid for.
  it('treats a missing quantity as none, never as one', () => {
    expect(countExtraSeats([item(SEAT, null)], SEAT)).toBe(0)
    expect(countExtraSeats([item(SEAT, undefined)], SEAT)).toBe(0)
    expect(countExtraSeats([{ quantity: 4 }], SEAT)).toBe(0)
  })

  it('refuses nonsense quantities instead of propagating them', () => {
    expect(countExtraSeats([item(SEAT, 0)], SEAT)).toBe(0)
    expect(countExtraSeats([item(SEAT, -3)], SEAT)).toBe(0)
    expect(countExtraSeats([item(SEAT, Number.NaN)], SEAT)).toBe(0)
    expect(countExtraSeats([item(SEAT, Number.POSITIVE_INFINITY)], SEAT)).toBe(0)
    expect(countExtraSeats([item(SEAT, 2.7)], SEAT)).toBe(2)
  })

  // With no seat price configured the add-on is never offered, so nothing
  // in a session is one, whatever it claims.
  it('counts nothing when no seat price is configured', () => {
    expect(countExtraSeats([item(SEAT, 3)], '')).toBe(0)
    // The input that actually needs the guard: an unconfigured id would
    // otherwise match a line with an empty one, and hand out machines.
    expect(countExtraSeats([item('', 3)], '')).toBe(0)
  })

  it('survives an empty session', () => {
    expect(countExtraSeats([], SEAT)).toBe(0)
  })
})
