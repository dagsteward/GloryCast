import { useLicence } from './useLicence'

/**
 * What to call the person at the desk.
 *
 * There are no accounts, so there is no person to name. The licence holder
 * is the one real identity the app has, and when there is no licence the
 * honest answer is nothing at all — better a greeting with no name than a
 * greeting addressed to a demo user who does not exist.
 */
export function useOperatorName(): string | null {
  const { entitlement } = useLicence()
  const org = entitlement.license?.organisation?.trim()
  return org && org.length > 0 ? org : null
}
