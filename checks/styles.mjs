import { readFile } from 'node:fs/promises'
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
  if (result.errored || result.maxWarningsExceeded) {
    throw new Error(result.report)
  }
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

if (import.meta.main) {
  await Promise.all(
    process.argv.slice(2).map(async (filename) => {
      await checkStyles(filename, await readFile(filename, 'utf8'))
    }),
  )
}
