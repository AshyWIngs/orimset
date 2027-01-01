import { createRegistry } from './registry.ts'

// The renderer contract is independent of the content model revision.
export const articleRenderer = {
  type: 'article',
  contractVersion: 1,
  implementationId: 'orimset.article.1',
} as const

export const resolveRenderer = createRegistry<'reader' | 'fallback'>(
  [{ ...articleRenderer, component: 'reader' }],
  'fallback',
)
