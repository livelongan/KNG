#!/usr/bin/env node
/**
 * List eligible novel files or compare source/output chapter coverage (Node 18+, no dependencies).
 *
 * List:    node list-chapters.mjs <file-or-directory> [more inputs...]
 * Compare: node list-chapters.mjs <source-directory> <output-directory>
 * chars counts Unicode code points after whitespace is removed; it is not a word count.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'

const CHAPTER_EXT = new Set(['.md', '.markdown', '.txt'])
const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
])
const EXCLUDED_NAMES = new Set([
  'summary.md',
  'readme.md',
  '_progress.md',
  '.novel-rewrite-progress.md',
  '.novel-outline-progress.md',
  '.novel-analyze-progress.md',
  '.novel-ming-progress.md',
  '.novel-stone-progress.md',
  '.novel-tang-progress.md',
  '.translate-zh-progress.md',
])
const OUTPUT_DIR_SUFFIXES = ['-copy', '-analysis', '-outline']
const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' })
const CJK_NUMERAL_CHAPTER = /第[〇零一二两三四五六七八九十百千万]+[章节回]/

function isChapterFile(name) {
  const lower = name.toLowerCase()
  if (lower.startsWith('.') || EXCLUDED_NAMES.has(lower)) {
    return false
  }
  const extension = lower.slice(lower.lastIndexOf('.'))
  return CHAPTER_EXT.has(extension)
}

function isExcludedDirectory(name) {
  const lower = name.toLowerCase()
  return (
    lower.startsWith('.') ||
    EXCLUDED_DIRS.has(lower) ||
    OUTPUT_DIR_SUFFIXES.some((suffix) => lower.endsWith(suffix))
  )
}

function walkFiles(directory) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!isExcludedDirectory(entry.name)) {
        files.push(...walkFiles(fullPath))
      }
    } else if (entry.isFile() && isChapterFile(entry.name)) {
      files.push(fullPath)
    }
  }
  return files
}

function resolveInput(input) {
  const fullPath = resolve(input)
  let info
  try {
    info = statSync(fullPath)
  } catch (error) {
    throw new Error(`输入路径不存在或不可访问「${input}」: ${error.message}`)
  }
  if (info.isDirectory()) {
    return { path: fullPath, isDirectory: true }
  }
  if (info.isFile() && isChapterFile(basename(fullPath))) {
    return { path: fullPath, isDirectory: false }
  }
  throw new Error(`输入必须是目录或 .md/.markdown/.txt 文件: ${input}`)
}

function displayPath(fullPath) {
  const fromCwd = relative(process.cwd(), fullPath)
  return fromCwd && !fromCwd.startsWith(`..${sep}`) && fromCwd !== '..'
    ? fromCwd.replaceAll(sep, '/')
    : fullPath.replaceAll(sep, '/')
}

function sortPaths(paths, root) {
  return paths.sort((left, right) =>
    collator.compare(
      relative(root, left).replaceAll(sep, '/'),
      relative(root, right).replaceAll(sep, '/'),
    ),
  )
}

function analyze(fullPath) {
  const buffer = readFileSync(fullPath)
  const text = buffer.toString('utf8')
  const lines = text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length
  const chars = [...text].filter((character) => !/\s/u.test(character)).length
  return { path: displayPath(fullPath), lines, chars, bytes: buffer.length }
}

function collectFromInputs(inputs) {
  const found = new Set()
  for (const input of inputs) {
    const target = resolveInput(input)
    if (target.isDirectory) {
      for (const file of walkFiles(target.path)) {
        found.add(file)
      }
    } else {
      found.add(target.path)
    }
  }
  return [...found].sort((left, right) =>
    collator.compare(displayPath(left), displayPath(right)),
  )
}

function compareDirectories(source, output) {
  const isSameOrChild = (parent, candidate) => {
    const pathFromParent = relative(parent, candidate)
    return (
      pathFromParent === '' ||
      (!isAbsolute(pathFromParent) &&
        pathFromParent !== '..' &&
        !pathFromParent.startsWith(`..${sep}`))
    )
  }
  if (isSameOrChild(source, output) || isSameOrChild(output, source)) {
    throw new Error('原稿目录与副本目录不能相同或互相嵌套;请使用独立目录进行覆盖对比。')
  }
  const sourceFiles = sortPaths(walkFiles(source), source)
  const outputFiles = sortPaths(walkFiles(output), output)
  const key = (file, root) =>
    relative(root, file).replaceAll(sep, '/').toLocaleLowerCase('en-US')
  const sourceKeys = sourceFiles.map((file) => key(file, source))
  const outputKeys = outputFiles.map((file) => key(file, output))
  const sourceSet = new Set(sourceKeys)
  const outputSet = new Set(outputKeys)
  const missingInCopy = sourceFiles
    .filter((file) => !outputSet.has(key(file, source)))
    .map((file) => relative(source, file).replaceAll(sep, '/'))
  const extraInCopy = outputFiles
    .filter((file) => !sourceSet.has(key(file, output)))
    .map((file) => relative(output, file).replaceAll(sep, '/'))
  const duplicateSourcePaths = duplicateKeys(sourceKeys)
  const duplicateOutputPaths = duplicateKeys(outputKeys)
  return {
    count: sourceFiles.length,
    sourceCount: sourceFiles.length,
    copyCount: outputFiles.length,
    missingInCopy,
    extraInCopy,
    duplicateSourcePaths,
    duplicateOutputPaths,
  }
}

function duplicateKeys(keys) {
  const seen = new Set()
  const duplicates = new Set()
  for (const item of keys) {
    if (seen.has(item)) {
      duplicates.add(item)
    }
    seen.add(item)
  }
  return [...duplicates]
}

function main() {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    throw new Error(
      '用法: node list-chapters.mjs <文件或目录>...  或  node list-chapters.mjs <原稿目录> <副本目录>',
    )
  }

  if (args.length === 2) {
    const first = resolveInput(args[0])
    const second = resolveInput(args[1])
    if (first.isDirectory && second.isDirectory) {
      const report = compareDirectories(first.path, second.path)
      console.log(JSON.stringify(report, null, 2))
      return
    }
  }

  const files = collectFromInputs(args)
  if (files.length === 0) {
    throw new Error('没有找到可处理的 .md/.markdown/.txt 文件;请检查输入路径和扫描范围。')
  }
  const results = files.map(analyze)
  const totalBytes = results.reduce((sum, file) => sum + file.bytes, 0)
  const totalChars = results.reduce((sum, file) => sum + file.chars, 0)
  const orderWarnings = results
    .filter((file) => CJK_NUMERAL_CHAPTER.test(file.path))
    .map((file) => file.path)

  console.log(
    JSON.stringify(
      {
        count: results.length,
        totalBytes,
        totalChars,
        charsDefinition: 'Unicode code points excluding whitespace; not a word count',
        orderWarnings,
        files: results,
      },
      null,
      2,
    ),
  )
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
