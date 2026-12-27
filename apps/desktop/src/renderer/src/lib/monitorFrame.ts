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
/*
 * The ratio may be a number or a CSS ratio string.
 *
 * Callers pass both and both are correct. The output format store holds
 * '16 / 9', while VerticalMonitor computes width / height. CSS accepts
 * either in both places this lands: `aspect-ratio: 16 / 9` is the canonical
 * form, and `calc(42vh * 16 / 9)` is valid because calc allows multiplying
 * and dividing by plain numbers. The string is in fact the more exact of the
 * two, since 16 / 9 does not round.
 *
 * The signature said `number`, which was simply untrue of half the call
 * sites — found by type-checking the renderer for the first time.
 */
export function monitorFrame(ratio: number | string, maxHeight = '42vh'): CSSProperties {
  return {
    aspectRatio: ratio,
    width: `min(100%, calc(${maxHeight} * ${ratio}))`,
    maxHeight,
  }
}
