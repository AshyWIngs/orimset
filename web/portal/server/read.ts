import {
  readContent,
  type Publication,
} from '../../../sdk/public/dist/index.js'
import type { Article, ArticleResult } from '../article'

function articleFrom(publication: Publication): Article {
  const { publicationVersion, fields } = publication
  if (!Number.isSafeInteger(publicationVersion) || publicationVersion < 1) {
    throw new TypeError('Invalid publication version')
  }
  const seen = new Set<string>()
  const text = new Map<string, string>()
  for (const { key, type, value } of fields) {
    if (seen.has(key) || value === undefined) {
      throw new TypeError('Duplicate or incomplete field')
    }
    seen.add(key)
    if (type !== 'text' || value === null) continue
    if (typeof value !== 'string') throw new TypeError('Invalid text value')
    if (value.trim()) text.set(key, value)
  }
  const title = text.get('title')
  const body = text.get('body')
  if (!title || !body) throw new TypeError('Incomplete article')
  return { title, body, summary: text.get('summary'), publicationVersion }
}

function apiOrigin(baseUrl: string) {
  const url = new URL(baseUrl)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new TypeError('Expected an API origin')
  }
  return url.origin
}

export async function readArticle(
  baseUrl: string,
  { locale, slug }: { locale: string; slug: string },
): Promise<ArticleResult> {
  try {
    const { data, response, error } = await readContent({
      baseUrl: apiOrigin(baseUrl),
      path: { collection: 'articles', slug },
      query: { locale },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (response?.status === 404 && error?.code === 'content_not_found') {
      return { status: 404 }
    }
    if (response?.status === 200 && data?.locale === locale) {
      return { status: 200, article: articleFrom(data) }
    }
  } catch {
    // Never serialize upstream diagnostics or the installation origin.
  }
  return { status: 503 }
}
