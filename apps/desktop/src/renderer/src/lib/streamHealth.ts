/**
 * Grading a live stream at a glance.
 *
 * An operator mid-service cannot read numbers. They need to know one thing:
 * is the broadcast fine, is it under pressure, or is it failing. Everything
 * here reduces FFmpeg's figures to that.
 *
 * The grades are deliberately not "good / normal / poor". "Normal" tells an
 * operator nothing about whether to act, and "poor" arrives too late to be
 * a warning. These name what the encoder is doing:
 *
 *   Clean      — keeping up with real time, nothing being thrown away.
 *   Holding    — keeping up, but with no headroom, or losing the odd frame.
 *                The show is fine; something else on the machine is not.
 *   Straining  — falling behind real time, or dropping frames steadily.
 *                Viewers are seeing this.
 */
import type { StreamStats } from '../hooks/useStreamController'

export type HealthGrade = 'clean' | 'holding' | 'straining'

export interface Health {
  grade: HealthGrade
  label: string
  /** Tailwind text colour for the label and dot. */
  tone: string
  /** Tailwind background + border for the pill. */
  pill: string
  /** One sentence an operator can act on. */
  detail: string
}

/**
 * `speed` is the honest signal: below 1.0 means FFmpeg is encoding slower
 * than real time, so the buffer is filling and the platform will eventually
 * be starved. Dropped frames are the second: FFmpeg discarding work to keep
 * up is already visible to viewers.
 *
 * The thresholds leave a margin. 1.00 exactly is normal and fluctuates, so
 * grading anything under 1.0 as trouble would cry wolf through every
 * service; 0.97 is where the trend, not the jitter, has turned.
 */
const KEEPING_UP = 0.97
const FALLING_BEHIND = 0.92

export function gradeStream(stats: StreamStats | null, droppedSinceLastCheck = 0): Health | null {
  if (!stats) return null

  const behind = stats.speed > 0 && stats.speed < FALLING_BEHIND
  const tight  = stats.speed > 0 && stats.speed < KEEPING_UP

  if (behind || droppedSinceLastCheck > 2) {
    return {
      grade: 'straining',
      label: 'Straining',
      tone: 'text-red-400',
      pill: 'bg-red-500/12 border-red-500/30',
      detail: behind
        ? `Encoding at ${stats.speed.toFixed(2)}× real time — the stream is falling behind. Lower the resolution or bitrate, or close other applications.`
        : `Dropping frames to keep up (${stats.dropped} so far). Viewers are seeing this.`,
    }
  }

  if (tight || droppedSinceLastCheck > 0) {
    return {
      grade: 'holding',
      label: 'Holding',
      tone: 'text-amber-400',
      pill: 'bg-amber-500/12 border-amber-500/30',
      detail: tight
        ? `Encoding at ${stats.speed.toFixed(2)}× real time — keeping up, but with no headroom.`
        : 'The odd dropped frame. Worth watching, not yet worth acting on.',
    }
  }

  return {
    grade: 'clean',
    label: 'Clean',
    tone: 'text-emerald-400',
    pill: 'bg-emerald-500/12 border-emerald-500/30',
    detail: `Encoding at ${stats.speed.toFixed(2)}× real time, ${stats.bitrate}. Nothing being dropped.`,
  }
}
