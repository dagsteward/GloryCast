import type { CSSProperties } from 'react'

/**
 * Size a monitor to an output's shape, capped by height.
 *
 * aspect-ratio alone is not enough and the failure is silent. These boxes
 * hold an absolutely-positioned canvas, so there is no content to size
 * against, and in a flex column `mx-auto` suppresses the cross-axis
 * stretch — the width resolves to zero, the ratio multiplies it to zero,
 * and the monitor vanishes while its canvas carries on compositing
 * perfectly. It cost an investigation twice before this was shared.
 *
 * Deriving the width from the cap is what makes it work for every shape:
 * a width basis is right for 16:9 and squashes anything tall, a height
 * basis does the reverse. Verified across 2.39, 16:9, 1:1, 4:5 and 9:16.
 */
export function monitorFrame(ratio: number, maxHeight = '42vh'): CSSProperties {
  return {
    aspectRatio: ratio,
    width: `min(100%, calc(${maxHeight} * ${ratio}))`,
    maxHeight,
  }
}
