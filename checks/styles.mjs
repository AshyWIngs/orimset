import { json } from 'node:stream/consumers'
import process from 'node:process'
import { parse } from '@vue/compiler-sfc'
import stylelint from 'stylelint'

async function checkCss(filename, code) {
  const result = await stylelint.lint({
    code,
    codeFilename: filename,
    formatter: 'string',
    maxWarnings: 0,
  })
  if (!result.errored && !result.maxWarningsExceeded) return
  throw new Error(result.report)
}

export async function checkStyles(filename, text) {
  if (filename.toLowerCase().endsWith('.css')) return checkCss(filename, text)
  const { descriptor, errors } = parse(text, { filename })
  if (errors.length) throw new Error(filename + ': ' + errors.join('\n'))
  // Preserve source line numbers in diagnostics for every inline style block.
  await Promise.all(
    descriptor.styles.map(async (block) => {
      if (block.src) return
      if (block.lang && block.lang !== 'css') {
        throw new Error(filename + ': configure a parser for ' + block.lang)
      }
      const code = '\n'.repeat(block.loc.start.line - 1) + block.content
      return checkCss(filename, code)
    }),
  )
}

export async function checkSources(sources) {
  await Promise.all(
    Object.entries(sources).map(([filename, code]) =>
      checkStyles(filename, code),
    ),
  )
}

if (import.meta.main) {
  await checkSources(await json(process.stdin))
}
