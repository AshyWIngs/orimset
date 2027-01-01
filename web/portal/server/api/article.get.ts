import { articleAddress } from '../../article'
import { readArticle } from '../read'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const query = getQuery(event)
  const address = articleAddress(query.locale, query.slug)
  if (!address || Object.keys(query).length !== 2) {
    setResponseStatus(event, 404)
    return { status: 404 } as const
  }
  const result = await readArticle(useRuntimeConfig(event).apiUrl, address)
  setResponseStatus(event, result.status)
  return result
})
