#!/usr/bin/env node
/**
 * Validate required novel-outline files and check basic cross-document consistency.
 * Structural errors exit non-zero; semantic findings are warnings for human review.
 * Node 18+, no dependencies.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const REQUIRED_FILES = ['01-', '02-', '03-', '04-', '05-']
const REQUIRED_SECTIONS = {
  '01-': ['一句话核心', '主要人物'],
  '02-': ['故事结构', '主线因果链', '高潮与结局'],
  '03-': ['逐章大纲'],
  '04-': ['自检'],
  '05-': ['连续性待办'],
}
const ERROR_CODES = new Set([
  'DUPLICATE_FILE',
  'FILE_READ_ERROR',
  'MISSING_FILE',
  'MISSING_SECTION',
  'NO_CHAPTER_TABLE',
  'UNBALANCED_FENCE',
  'CHAPTER_TABLE_MISSING_COLUMN',
])

function fatal(message) {
  console.error(message)
  process.exit(1)
}

const input = process.argv[2]
if (!input) {
  fatal('用法: node verify-outline.mjs <书名-outline 目录>')
}

const dir = resolve(input)
try {
  if (!statSync(dir).isDirectory()) {
    fatal(`输入路径不是目录: ${dir}`)
  }
} catch (error) {
  fatal(`无法访问输入目录「${dir}」: ${error.message}`)
}

const findings = []
function addFinding(code, message, detail = '') {
  findings.push({
    severity: ERROR_CODES.has(code) ? 'error' : 'warning',
    code,
    message,
    detail,
  })
}

let entries
try {
  entries = readdirSync(dir).sort()
} catch (error) {
  fatal(`无法读取输入目录「${dir}」: ${error.message}`)
}

const files = {}
for (const prefix of REQUIRED_FILES) {
  const matches = entries.filter(
    (entry) => entry.startsWith(prefix) && entry.toLowerCase().endsWith('.md'),
  )
  if (matches.length === 0) {
    addFinding('MISSING_FILE', `缺少 ${prefix}*.md`)
    files[prefix] = null
    continue
  }
  if (matches.length > 1) {
    addFinding('DUPLICATE_FILE', `${prefix} 有多个候选文件,请保留唯一文件`, matches.join('、'))
  }
  const name = matches[0]
  try {
    files[prefix] = { name, text: readFileSync(join(dir, name), 'utf8') }
  } catch (error) {
    addFinding('FILE_READ_ERROR', `无法读取 ${name}`, error.message)
    files[prefix] = null
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function getSection(text, title) {
  const heading = new RegExp(`^##\\s+${escapeRegExp(title)}\\s*$`, 'm')
  const match = heading.exec(text)
  if (!match) {
    return null
  }
  const start = match.index + match[0].length
  const nextHeading = /^##\s+/gm
  nextHeading.lastIndex = start
  const next = nextHeading.exec(text)
  return text.slice(start, next ? next.index : text.length)
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

function firstColumn(sectionText, ignored = []) {
  const ignoredSet = new Set(ignored)
  return sectionText
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'))
    .map((line) => splitTableRow(line)[0] ?? '')
    .filter((value) => value && !ignoredSet.has(value) && !/^:?-+:?$/.test(value))
}

function scanTableWidths(file) {
  const lines = file.text.split(/\r?\n/)
  for (let index = 0; index < lines.length; ) {
    if (!lines[index].trim().startsWith('|')) {
      index++
      continue
    }
    const tableLines = []
    while (index < lines.length && lines[index].trim().startsWith('|')) {
      tableLines.push(lines[index])
      index++
    }
    const expected = splitTableRow(tableLines[0]).length
    const mismatches = tableLines
      .map((line, offset) => ({ line: line.trim(), row: offset + 1 }))
      .filter(({ line }) => splitTableRow(line).length !== expected)
    if (mismatches.length > 0) {
      addFinding(
        'TABLE_COLUMN_MISMATCH',
        `${file.name} 有表格行列数不一致`,
        mismatches.map(({ row, line }) => `表内第 ${row} 行: ${line}`).join('\n'),
      )
    }
  }
}

function checkFences(file) {
  let openFenceLength = 0
  let openLine = 0
  const lines = file.text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(`{3,})(.*)$/.exec(lines[index])
    if (!match) {
      continue
    }
    const fenceLength = match[1].length
    if (openFenceLength === 0) {
      openFenceLength = fenceLength
      openLine = index + 1
    } else if (fenceLength >= openFenceLength && match[2].trim() === '') {
      openFenceLength = 0
      openLine = 0
    }
  }
  if (openFenceLength > 0) {
    addFinding(
      'UNBALANCED_FENCE',
      `${file.name} 有未闭合的 Markdown 代码围栏`,
      `起始行 ${openLine}`,
    )
  }
}

for (const [prefix, required] of Object.entries(REQUIRED_SECTIONS)) {
  const file = files[prefix]
  if (!file) {
    continue
  }
  for (const title of required) {
    if (getSection(file.text, title) === null) {
      addFinding('MISSING_SECTION', `${file.name} 缺少「## ${title}」小节`)
    }
  }
}

for (const prefix of REQUIRED_FILES) {
  const file = files[prefix]
  if (!file) {
    continue
  }
  checkFences(file)
  scanTableWidths(file)
}

let chapterCount = 0
let outlineText = ''
if (files['03-']) {
  outlineText = files['03-'].text
  const lines = outlineText.split(/\r?\n/)
  const chapterNumbers = []
  let sawChapterTable = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line.startsWith('|')) {
      continue
    }
    const header = splitTableRow(line)
    if (!header.includes('章节')) {
      continue
    }
    sawChapterTable = true
    const requiredColumns = ['章节', '一句话梗概', '冲突与选择', '结果/推进']
    const missingColumns = requiredColumns.filter((column) => !header.includes(column))
    if (missingColumns.length > 0) {
      addFinding(
        'CHAPTER_TABLE_MISSING_COLUMN',
        '03 逐章表缺少核心列',
        missingColumns.join('、'),
      )
    }
    const chapterColumn = header.indexOf('章节')
    index++
    while (index < lines.length && lines[index].trim().startsWith('|')) {
      const cells = splitTableRow(lines[index])
      const value = cells[chapterColumn] ?? ''
      const chapterNumber = /^(?:第)?(\d+)(?:章|回)?$/.exec(value)
      const parsedChapterNumber = chapterNumber ? Number(chapterNumber[1]) : NaN
      if (Number.isSafeInteger(parsedChapterNumber)) {
        chapterNumbers.push(String(parsedChapterNumber))
        for (const column of ['一句话梗概', '冲突与选择', '结果/推进']) {
          const cell = cells[header.indexOf(column)] ?? ''
          if (!cell || /^<.*>$/.test(cell)) {
            addFinding(
              'EMPTY_CHAPTER_DETAIL',
              `03 第 ${parsedChapterNumber} 章的「${column}」未填写`,
              lines[index].trim(),
            )
          }
        }
      } else if (!/^:?-+:?$/.test(value) && value !== '章节' && value) {
        addFinding(
          chapterNumber ? 'CHAPTER_NUMBER_OUT_OF_RANGE' : 'NON_NUMERIC_CHAPTER',
          chapterNumber
            ? `03 逐章表章节编号超出安全范围: ${value}`
            : `03 逐章表章节编号无法识别: ${value}`,
          lines[index].trim(),
        )
      }
      index++
    }
  }
  chapterCount = chapterNumbers.length
  if (!sawChapterTable || chapterCount === 0) {
    addFinding('NO_CHAPTER_TABLE', '03 未找到有章节数据的逐章表')
  }
  const duplicates = [...new Set(chapterNumbers.filter((number, i) => chapterNumbers.indexOf(number) !== i))]
  if (duplicates.length > 0) {
    addFinding('DUPLICATE_CHAPTER', '03 逐章表章节编号重复', duplicates.join('、'))
  }
  if (new Set(chapterNumbers).size > 0) {
    const sorted = [...new Set(chapterNumbers)].sort((a, b) => Number(a) - Number(b))
    const gaps = []
    for (let index = 1; index < sorted.length; index++) {
      const previous = Number(sorted[index - 1])
      const current = Number(sorted[index])
      if (current - previous > 1) {
        gaps.push(
          current - previous <= 1000
            ? Array.from({ length: current - previous - 1 }, (_, offset) =>
                String(previous + offset + 1),
              ).join('、')
            : `${previous + 1}–${current - 1}`,
        )
      }
    }
    if (gaps.length > 0) {
      addFinding('CHAPTER_NUMBER_GAP', '03 逐章表章节编号存在缺口,请核对是否有意跳号', gaps.join('、'))
    }
  }
}

let foreshadowingCount = 0
if (files['04-']) {
  const text = files['04-'].text
  const foreshadowing = getSection(text, '伏笔/承诺表(按需)')
  if (foreshadowing !== null) {
    const listedIds = firstColumn(foreshadowing, ['编号', '线索/承诺'])
    const ids = listedIds.filter((value) => /^F\d{2,}$/.test(value))
    foreshadowingCount = ids.length
    const malformedIds = listedIds.filter((value) => !/^F\d{2,}$/.test(value))
    if (malformedIds.length > 0) {
      addFinding(
        'BAD_FORESHADOW_ID',
        '04 伏笔编号应使用 F01 式两位及以上编号',
        malformedIds.join('、'),
      )
    }
    const duplicates = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
    if (duplicates.length > 0) {
      addFinding('DUPLICATE_FORESHADOW', '04 伏笔编号重复', duplicates.join('、'))
    }
    const outlineAndMain = `${files['02-']?.text ?? ''}\n${outlineText}`
    const undefinedIds = [...new Set([...outlineAndMain.matchAll(/\bF\d{2,}\b/g)].map((m) => m[0]))]
      .filter((id) => !ids.includes(id))
    if (undefinedIds.length > 0) {
      addFinding('UNDEFINED_FORESHADOW', '02/03 引用了未在 04 定义的伏笔编号', undefinedIds.join('、'))
    }
    const unreferencedIds = ids.filter((id) => !outlineAndMain.includes(id))
    if (unreferencedIds.length > 0) {
      addFinding(
        'UNREFERENCED_FORESHADOW',
        '04 中的伏笔尚未关联到 02/03 的章节规划',
        unreferencedIds.join('、'),
      )
    }
  }
  const nameSection = getSection(text, '统一名表(有多名词/改名时)')
  if (nameSection !== null) {
    const names = firstColumn(nameSection, ['定稿名', '姓名', '名称'])
    const missingNames = names.filter((name) => !(files['01-']?.text ?? '').includes(name))
    if (missingNames.length > 0) {
      addFinding('NAME_NOT_IN_01', '04 统一名表中的名称未在 01 出现,请核对拼写/登记范围', missingNames.join('、'))
    }
  }
}

const unknownMermaidLabels = new Set()
let mermaidBlocks = 0
for (const prefix of ['01-', '05-']) {
  const file = files[prefix]
  if (!file) {
    continue
  }
  const blocks = [...file.text.matchAll(/```mermaid\b[^\r\n]*\r?\n([\s\S]*?)```/gi)]
  mermaidBlocks += blocks.length
  const names = new Set(
    firstColumn(getSection(files['01-']?.text ?? '', '主要人物') ?? '', [
      '姓名/称呼',
      '姓名',
    ]),
  )
  for (const block of blocks) {
    const syntax = block[1]
      .replace(/%%.*$/gm, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '')
      .replace(/\|[^|\r\n]*\|/g, '')
    const nonAscii = new Set([...syntax.matchAll(/[^\x00-\x7f]+/g)].map((match) => match[0]))
    for (const fragment of nonAscii) {
      addFinding(
        'MERMAID_NON_ASCII_SYNTAX',
        `${file.name} Mermaid 标签外存在非 ASCII 文本,请检查是否误作节点 id`,
        fragment,
      )
    }
    for (const match of block[1].matchAll(/\["([^"]+)"\]/g)) {
      const label = match[1].replace(/\(.*?\)/g, '').trim()
      if (prefix === '01-' && label && names.size > 0 && !names.has(label)) {
        unknownMermaidLabels.add(label)
      }
    }
  }
}
if (unknownMermaidLabels.size > 0) {
  addFinding(
    'MERMAID_LABELS_NOT_IN_TABLE',
    '01 Mermaid 人物标签未出现在主要人物表(如确为阵营/身份说明可忽略)',
    [...unknownMermaidLabels].join('、'),
  )
}

const errorCount = findings.filter((finding) => finding.severity === 'error').length
console.log(
  JSON.stringify(
    {
      files: Object.fromEntries(
        Object.entries(files).map(([prefix, file]) => [prefix, file?.name ?? null]),
      ),
      chapterCount,
      foreshadowingCount,
      mermaidBlocks,
      errorCount,
      warningCount: findings.length - errorCount,
      warnings: findings,
    },
    null,
    2,
  ),
)
if (errorCount > 0) {
  process.exitCode = 1
}
