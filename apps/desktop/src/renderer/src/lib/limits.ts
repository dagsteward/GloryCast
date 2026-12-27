import { UNLIMITED, type Limits } from '@glorycast/licensing'

// ─────────────────────────────────────────────────────────────────────────────
// What this copy of GloryCast is allowed to do.
//
// The entitlement arrives through a React hook, but most of the places that
// have to respect it are not components: the media engine adding a source,
// the compositor deciding whether there is a vertical feed, the main process
// opening a call. This is the one place all of them read.
//
// It starts UNLIMITED on purpose. The entitlement takes a moment to come back
// from the main process, and refusing to add a camera during that moment
// would look like a bug to someone who has paid.
// ─────────────────────────────────────────────────────────────────────────────

let current: Limits = UNLIMITED
let mark: string | null = null
const listeners = new Set<(l: Limits) => void>()

export function getLimits(): Limits {
  return current
}

export function setLimits(next: Limits): void {
  if (next === current) return
  current = next
  for (const fn of listeners) fn(next)
}

export function onLimitsChange(fn: (l: Limits) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/**
 * The mark burned into every output, or null.
 *
 * Kept beside the limits because it answers the same question - what may
 * this copy do - and because the compositor needs it synchronously, from
 * outside React, exactly as it needs the ceilings.
 */
export function getWatermark(): string | null {
  return mark
}

export function setWatermark(text: string | null): void {
  if (text === mark) return
  mark = text
  // The ceilings have not moved, but everything that listens re-applies
  // its whole entitlement, so one notification covers both.
  for (const fn of listeners) fn(current)
}

/** True when the free edition would stop this. Used to word the refusal. */
export function isLimited(): boolean {
  return current.maxSources !== Infinity
}

// ── Questions the UI asks ────────────────────────────────────────────────

/**
 * Why a thing is refused, or null when it is allowed.
 *
 * Returning the sentence rather than a boolean keeps the reason and the rule
 * in one place: every refusal then says the same thing, and says what to do
 * about it, instead of each call site inventing its own wording.
 */
export function refuseSource(currentCount: number): string | null {
  const max = current.maxSources
  if (currentCount < max) return null
  return `The free edition holds ${max} sources at once. Activate a licence to add more.`
}

export function refuseNdi(): string | null {
  return current.ndi ? null : 'NDI is part of the full edition. Activate a licence to use it.'
}

export function refuseGuests(): string | null {
  return current.guests ? null : 'Remote guests are part of the full edition. Activate a licence to invite one.'
}

export function refuseVertical(): string | null {
  return current.vertical
    ? null
    : 'The simultaneous vertical feed is part of the full edition. Activate a licence to turn it on.'
}

/**
 * The tallest output allowed, given what was asked for.
 *
 * A ceiling rather than a refusal: a free user who picks 1080p gets 720p and
 * a stream, not an error and nothing. The UI says so; this makes it true.
 */
export function capHeight(requested: number): number {
  return Math.min(requested, current.maxOutputHeight)
}
