#!/usr/bin/env node
/**
 * 校验 novel-analyze 产出文档的结构和基础一致性(零依赖,Node 18+)。
 *
 * 用法: node verify-analysis.mjs <书名-analysis 目录>
 * 结构错误会以非零状态结束;语义一致性问题作为 warning 输出,仍需人工核对。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const REQUIRED_SECTIONS = {
  '01-': ['全书结构', '情节主线', '逐章梗概', '未回收伏笔 / 疑点'],
  '02-': ['一句话简介', '简介（约 200 字）', '题材标签', '世界观', '信息依据与不确定项'],
  '03-': ['人物速览表', '关系图', '多重身份', '阵营划分', '关系明细表'],
  '04-': ['主时间线', '空间线', '人物弧线'],
  '05-': ['力量 / 能力体系', '组织与势力', '地理与场景', '物品 / 道具', '规则与禁忌', '专有名词表'],
}
const ERROR_CODES = new Set([
  'DUPLICATE_FILE',
  'FILE_READ_ERROR',
  'MISSING_FILE',
  'MISSING_SECTION',
  'NO_MERMAID',
  'UNBALANCED_FENCE',
  'MERMAID_NON_ASCII_ID',
])

function emitFatal(message) {
  console.error(message)
  process.exit(1)
}

const inputDir = process.argv[2]
if (!inputDir) {
  emitFatal('用法: node verify-analysis.mjs <书名-analysis 目录>')
}

const dir = resolve(inputDir)
try {
  if (!statSync(dir).isDirectory()) {
    emitFatal(`输入路径不是目录: ${dir}`)
  }
} catch (error) {
  emitFatal(`无法访问输入目录「${dir}」: ${error.message}`)
}

const warnings = []
function addIssue(code, message, detail = '') {
  warnings.push({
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
  emitFatal(`无法读取输入目录「${dir}」: ${error.message}`)
}

const files = {}
for (const prefix of Object.keys(REQUIRED_SECTIONS)) {
  const matches = entries.filter(
    (entry) => entry.startsWith(prefix) && entry.toLowerCase().endsWith('.md'),
  )
  if (matches.length === 0) {
    addIssue('MISSING_FILE', `缺少 ${prefix}*.md`)
    files[prefix] = null
    continue
  }
  if (matches.length > 1) {
    addIssue('DUPLICATE_FILE', `${prefix} 有多个候选文件,请保留唯一文件`, matches.join('、'))
  }
  const name = matches[0]
  try {
    files[prefix] = { name, text: readFileSync(join(dir, name), 'utf8') }
  } catch (error) {
    addIssue('FILE_READ_ERROR', `无法读取文件 ${name}`, error.message)
    files[prefix] = null
  }
}

function getSection(text, title) {
  const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const heading = new RegExp(`^##\\s+${escapedTitle}\\s*$`, 'm')
  const match = heading.exec(text)
  if (!match) {
    return null
  }
  const contentStart = match.index + match[0].length
  const nextHeading = /^##\s+/gm
  nextHeading.lastIndex = contentStart
  const nextMatch = nextHeading.exec(text)
  return text.slice(contentStart, nextMatch ? nextMatch.index : text.length)
}

function tableFirstColumn(sectionText) {
  const values = []
  for (const rawLine of sectionText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('|')) {
      continue
    }
    const value = (line.split('|')[1] ?? '').trim()
    if (
      !value ||
      ['姓名', '人物', '术语'].includes(value) ||
      /^:?-+:?$/.test(value)
    ) {
      continue
    }
    values.push(value)
  }
  return values
}

for (const [prefix, requiredSections] of Object.entries(REQUIRED_SECTIONS)) {
  const file = files[prefix]
  if (!file) {
    continue
  }
  for (const title of requiredSections) {
    if (getSection(file.text, title) === null) {
      addIssue('MISSING_SECTION', `${file.name} 缺少「## ${title}」小节`)
    }
  }
}

const overviewNames = new Set()
let mermaidBlocks = 0
if (files['03-']) {
  const overview = getSection(files['03-'].text, '人物速览表')
  if (overview !== null) {
    for (const name of tableFirstColumn(overview)) {
      overviewNames.add(name)
    }
  }

  const text = files['03-'].text
  const blocks = [...text.matchAll(/```mermaid\b[^\r\n]*\r?\n([\s\S]*?)```/gi)]
  mermaidBlocks = blocks.length
  if (mermaidBlocks === 0) {
    addIssue('NO_MERMAID', '03-人物关系.md 中没有 mermaid 关系图')
  }
  const fenceCount = [...text.matchAll(/^```/gm)].length
  if (fenceCount % 2 !== 0) {
    addIssue('UNBALANCED_FENCE', '03-人物关系.md 的 Markdown 代码围栏未配对')
  }

  const unknownLabels = new Set()
  for (const block of blocks) {
    const body = block[1]
    const syntax = body
      .replace(/%%.*$/gm, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '')
      .replace(/\|[^|\r\n]*\|/g, '')
    const nonAscii = new Set([...syntax.matchAll(/[^\x00-\x7f]+/g)].map((match) => match[0]))
    for (const fragment of nonAscii) {
      addIssue(
        'MERMAID_NON_ASCII_ID',
        `mermaid 语法或节点 id「${fragment}」含非 ASCII 字符;请将文本放入双引号标签`,
      )
    }
    for (const match of body.matchAll(/\["([^"]+)"\]/g)) {
      const core = match[1].replace(/\(.*?\)/g, '').trim()
      if (core && !overviewNames.has(core)) {
        unknownLabels.add(match[1])
      }
    }
  }
  if (unknownLabels.size > 0) {
    addIssue(
      'MERMAID_LABELS_NOT_IN_TABLE',
      '以下 mermaid 标签未出现在 03 速览表(若为身份/组织/地名可忽略):',
      [...unknownLabels].join('、'),
    )
  }
}

if (files['04-'] && files['03-']) {
  const arcSection = getSection(files['04-'].text, '人物弧线')
  if (arcSection !== null) {
    const unknownNames = [...arcSection.matchAll(/^### (.+)$/gm)]
      .map((match) => match[1].trim())
      .filter((name) => name && !overviewNames.has(name))
    if (unknownNames.length > 0) {
      addIssue(
        'ARC_NAME_NOT_IN_TABLE',
        '04 人物弧线的以下人物不在 03 人物速览表中(拼写不一致或漏登记):',
        unknownNames.join('、'),
      )
    }
  }
}

if (files['05-']) {
  const termsSection = getSection(files['05-'].text, '专有名词表')
  if (termsSection !== null) {
    const terms = tableFirstColumn(termsSection)
    const corpus = ['01-', '02-', '03-', '04-']
      .map((prefix) => files[prefix]?.text ?? '')
      .join('')
    const orphans = terms.filter((term) => !corpus.includes(term))
    if (orphans.length > 0) {
      addIssue(
        'ORPHAN_TERM',
        `以下 ${orphans.length} 个术语未在 01–04 中出现(孤立设定,请核对):`,
        orphans.slice(0, 20).join('、'),
      )
    }
  }
}

const errorCount = warnings.filter((item) => item.severity === 'error').length
console.log(
  JSON.stringify(
    {
      files: Object.fromEntries(
        Object.entries(files).map(([prefix, value]) => [prefix, value ? value.name : null]),
      ),
      mermaidBlocks,
      errorCount,
      warningCount: warnings.length - errorCount,
      warnings,
    },
    null,
    2,
  ),
)
if (errorCount > 0) {
  process.exitCode = 1
}
