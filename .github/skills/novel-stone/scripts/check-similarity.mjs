#!/usr/bin/env node
/**
 * Heuristically locate exact contiguous n-grams shared by two UTF-8 files (Node 18+, no dependencies).
 *
 * Usage: node check-similarity.mjs <source-file> <draft-file> [--n=12]
 * Matches are searched within each line; this is a review aid, not a plagiarism or copyright detector.
 */
import { readFileSync } from 'node:fs'
import process from 'node:process'

const MAX_CANDIDATES_PER_GRAM = 256
const args = process.argv.slice(2)
const files = []
let n = 12

for (const arg of args) {
  if (!arg.startsWith('--')) {
    files.push(arg)
    continue
  }
  const match = /^--n=(\d+)$/.exec(arg)
  if (!match) {
    console.error(`无效参数: ${arg};支持的参数只有 --n=<正整数>`)
    process.exit(1)
  }
  n = Number(match[1])
  if (!Number.isSafeInteger(n) || n < 1 || n > 1000) {
    console.error('--n 必须是 1 到 1000 之间的整数')
    process.exit(1)
  }
}

if (files.length !== 2) {
  console.error('用法: node check-similarity.mjs <原稿文件> <改写稿文件> [--n=12]')
  process.exit(1)
}

function readLines(filePath) {
  try {
    return readFileSync(filePath, 'utf8')
      .split(/\r\n|\n|\r/)
      .map((line) => [...line])
  } catch (error) {
    throw new Error(`无法读取文件「${filePath}」: ${error.message}`)
  }
}

function isWhitespace(character) {
  return /\s/u.test(character)
}

function countNonWhitespace(lines) {
  return lines.reduce(
    (total, line) => total + line.reduce((count, char) => count + Number(!isWhitespace(char)), 0),
    0,
  )
}

function gramAt(line, start, length) {
  return line.slice(start, start + length).join('')
}

function buildIndex(lines) {
  const index = new Map()
  let truncatedGramCount = 0
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]
    for (let offset = 0; offset + n <= line.length; offset++) {
      const gram = gramAt(line, offset, n)
      const occurrences = index.get(gram)
      if (!occurrences) {
        index.set(gram, [{ lineIndex, offset }])
      } else if (occurrences.length < MAX_CANDIDATES_PER_GRAM) {
        occurrences.push({ lineIndex, offset })
      } else if (occurrences.length === MAX_CANDIDATES_PER_GRAM) {
        truncatedGramCount++
        occurrences.push(null)
      }
    }
  }
  return { index, truncatedGramCount }
}

function findMatches(originalLines, draftLines, index) {
  const matches = []
  let duplicateChars = 0
  let matchedCharsIncludingWhitespace = 0

  for (let draftLineIndex = 0; draftLineIndex < draftLines.length; draftLineIndex++) {
    const draftLine = draftLines[draftLineIndex]
    let offset = 0
    while (offset + n <= draftLine.length) {
      const gram = gramAt(draftLine, offset, n)
      const candidates = index.get(gram)
      if (!candidates) {
        offset++
        continue
      }

      let bestLength = n
      let bestSource = candidates[0]
      for (const candidate of candidates) {
        if (!candidate) {
          continue
        }
        const sourceLine = originalLines[candidate.lineIndex]
        let length = n
        while (
          offset + length < draftLine.length &&
          candidate.offset + length < sourceLine.length &&
          draftLine[offset + length] === sourceLine[candidate.offset + length]
        ) {
          length++
        }
        if (length > bestLength) {
          bestLength = length
          bestSource = candidate
        }
      }

      const text = gramAt(draftLine, offset, bestLength)
      const nonWhitespaceLength = [...text].filter((char) => !isWhitespace(char)).length
      matches.push({
        length: bestLength,
        draftLine: draftLineIndex + 1,
        sourceLine: bestSource.lineIndex + 1,
        text,
      })
      duplicateChars += nonWhitespaceLength
      matchedCharsIncludingWhitespace += bestLength
      offset += bestLength
    }
  }

  matches.sort((left, right) => right.length - left.length || left.draftLine - right.draftLine)
  return { matches, duplicateChars, matchedCharsIncludingWhitespace }
}

try {
  const originalLines = readLines(files[0])
  const draftLines = readLines(files[1])
  const { index, truncatedGramCount } = buildIndex(originalLines)
  const { matches, duplicateChars, matchedCharsIncludingWhitespace } = findMatches(
    originalLines,
    draftLines,
    index,
  )
  const originalChars = countNonWhitespace(originalLines)
  const draftChars = countNonWhitespace(draftLines)
  const longestCommonRun = matches.reduce((max, match) => Math.max(max, match.length), 0)
  const output = {
    n,
    scope: 'exact contiguous Unicode code points within the same line',
    originalChars,
    copyChars: draftChars,
    draftChars,
    duplicateChars,
    matchedCharsIncludingWhitespace,
    ratio: draftChars === 0 ? 0 : Number((duplicateChars / draftChars).toFixed(4)),
    longestCommonRun,
    violationCount: matches.length,
    truncatedGramCount,
    truncatedCandidateNote:
      truncatedGramCount > 0
        ? `Some source n-grams had more than ${MAX_CANDIDATES_PER_GRAM} occurrences; results are approximate.`
        : '',
    violations: matches.slice(0, 50).map((match) => ({
      ...match,
      text:
        [...match.text].length > 60
          ? `${[...match.text].slice(0, 60).join('')}…(共 ${match.length} 字)`
          : match.text,
    })),
  }
  console.log(JSON.stringify(output, null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
