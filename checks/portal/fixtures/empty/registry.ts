// Both this fixture and coverage/portal-*/web/portal are four levels deep.
import { createRegistry as register } from '../../../../web/portal/registry'

export function createRegistry<T>(_entries: readonly unknown[], fallback: T) {
  return register([], fallback)
}
