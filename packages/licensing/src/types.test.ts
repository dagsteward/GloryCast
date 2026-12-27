import { describe, it, expect } from 'vitest'
import {
  evaluateEntitlement, normaliseKey, formatKey,
  TRIAL_DAYS, RENEWAL_GRACE_DAYS,
  type SignedLicense, type TrialRecord,
  FREE_LIMITS,
  UNLIMITED,
} from './types'

const DEVICE = 'machine-aaaa-bbbb'
const iso = (daysFromNow: number) =>
  new Date(Date.now() + daysFromNow * 86_400_000).toISOString()

const licence = (over: Partial<SignedLicense['payload']> = {}): SignedLicense => ({
  payload: {
    key: 'GC-TEST-TEST-TEST',
    organisation: 'Example Broadcast',
    email: 'owner@example.com',
    issuedAt: iso(-10),
    expiresAt: iso(355),
    seats: 1,
    devices: [DEVICE],
    ...over,
  },
  signature: 'not-checked-here',
  lastValidatedAt: iso(0),
})

const trial = (startedDaysAgo: number): TrialRecord => ({
  startedAt: iso(-startedDaysAgo),
  highWaterMark: iso(0),
})

describe('evaluateEntitlement', () => {
  it('grants a valid licence on an activated machine', () => {
    const e = evaluateEntitlement({
      license: licence(), signatureValid: true, deviceId: DEVICE, trial: null,
    })
    expect(e.active).toBe(true)
    expect(e.blockNewBroadcast).toBe(false)
    expect(e.watermark).toBe(false)
  })

  it('refuses a licence whose signature does not check out', () => {
    // The whole point of signing. A forged licence file must not unlock it.
    const e = evaluateEntitlement({
      license: licence(), signatureValid: false, deviceId: DEVICE, trial: null,
    })
    expect(e.active).toBe(false)
  })

  it('refuses a valid licence on a machine it was not activated for', () => {
    const e = evaluateEntitlement({
      license: licence(), signatureValid: true, deviceId: 'some-other-machine', trial: null,
    })
    expect(e.active).toBe(false)
  })

  it('keeps a just-expired licence working through the grace period', () => {
    // A card that failed on a Saturday night must not take Sunday off air.
    const e = evaluateEntitlement({
      license: licence({ expiresAt: iso(-1) }),
      signatureValid: true, deviceId: DEVICE, trial: null,
    })
    expect(e.active).toBe(true)
  })

  it('stops a licence that is past expiry and past grace', () => {
    const e = evaluateEntitlement({
      license: licence({ expiresAt: iso(-(RENEWAL_GRACE_DAYS + 5)) }),
      signatureValid: true, deviceId: DEVICE, trial: null,
    })
    expect(e.active).toBe(false)
  })

  it('runs a trial that has not run out', () => {
    const e = evaluateEntitlement({
      license: null, signatureValid: false, deviceId: DEVICE, trial: trial(3),
    })
    expect(e.active).toBe(true)
    expect(e.daysRemaining).toBeGreaterThan(0)
  })

  it('drops an elapsed trial into the free edition rather than locking it', () => {
    const e = evaluateEntitlement({
      license: null, signatureValid: false, deviceId: DEVICE, trial: trial(TRIAL_DAYS + 1),
    })
    expect(e.state).toBe('free')
    // Active, because the free edition is a product and not a lockout.
    expect(e.active).toBe(true)
    expect(e.daysRemaining).toBe(0)
    // It may still broadcast. What it may NOT do is in the limits.
    expect(e.blockNewBroadcast).toBe(false)
    expect(e.watermark).toBe(true)
    expect(e.limits).toEqual(FREE_LIMITS)
  })

  it('gives the trial and a paid licence everything', () => {
    const inTrial = evaluateEntitlement({
      license: null, signatureValid: false, deviceId: DEVICE, trial: trial(3),
    })
    expect(inTrial.limits).toEqual(UNLIMITED)

    const paid = evaluateEntitlement({
      license: licence(), signatureValid: true, deviceId: DEVICE, trial: null,
    })
    expect(paid.state).toBe('licensed')
    expect(paid.limits).toEqual(UNLIMITED)
  })

  it('keeps the free ceilings meaningful', () => {
    // If these ever match UNLIMITED the free edition has quietly become the
    // paid one, and nobody would notice from the UI.
    expect(FREE_LIMITS.maxSources).toBeLessThan(UNLIMITED.maxSources)
    expect(FREE_LIMITS.maxOutputHeight).toBeLessThan(UNLIMITED.maxOutputHeight)
    expect(FREE_LIMITS.vertical).toBe(false)
    expect(FREE_LIMITS.ndi).toBe(false)
    expect(FREE_LIMITS.guests).toBe(false)
  })

  it('always says something a person can act on', () => {
    // The message is the only thing the operator sees in the dialog.
    for (const input of [
      { license: licence(), signatureValid: true, deviceId: DEVICE, trial: null },
      { license: licence(), signatureValid: false, deviceId: DEVICE, trial: null },
      { license: null, signatureValid: false, deviceId: DEVICE, trial: trial(TRIAL_DAYS + 1) },
      { license: null, signatureValid: false, deviceId: DEVICE, trial: null },
    ]) {
      const e = evaluateEntitlement(input)
      expect(e.message.length).toBeGreaterThan(8)
    }
  })
})

describe('key formatting', () => {
  it('reads a key back however the customer pasted it', () => {
    // People paste from an email with spaces, newlines and lowercase.
    const canonical = normaliseKey('GC-ABCD-EFGH-IJKL')
    for (const typed of [
      'gc-abcd-efgh-ijkl', '  GC-ABCD-EFGH-IJKL  ',
      'GC-ABCD-EFGH-IJKL\n', 'gc abcd efgh ijkl',
    ]) {
      expect(normaliseKey(typed)).toBe(canonical)
    }
  })

  it('formats back to something readable', () => {
    expect(formatKey(normaliseKey('gc-abcd-efgh-ijkl'))).toMatch(/-/)
  })
})
