#!/usr/bin/env node
// Token file reader and writer for vsc-palette. Zero dependencies.
//
// A token file is JSONC in either of two forms, told apart per node, so a
// file may mix them:
//   flat:   { "statusBar.background": "hwb(85 13.72% 69.45%)" }
//   nested: { "statusBar": { "background": "hwb(85 13.72% 69.45%)" } }
// A string is a colour; an object is a group whose keys continue the
// colour ID, joined by "."; an object holding "from" is reserved for
// colour expressions (base + factors), not supported yet.
//
// Usage:
//   node tokens.mjs read <tokenFile>                  -> [{key, hwb}]
//   node tokens.mjs format <tokenFile>                -> "flat" | "nested" | "mixed"
//   node tokens.mjs write <tokenFile> <changes.json>  ([{key, hwb}])
//   node tokens.mjs create <tokenFile> <tokens.json> [--flat]
// write replaces each value in place by its key path, keeping the file's
// form, comments and key order; a key the file lacks is added to its group
// (or a new group, or the end of a flat file).

import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const HWB = /^hwb\([^()]+\)$/u
const HEADER =
  '  // Source of truth for workbench.colorCustomizations (vsc-palette skill).\n' +
  '  // Edit here (or via the skill), then project; hex in settings.json is generated.\n'

class TokenError extends Error {}

function locate(text, index) {
  const before = text.slice(0, index).split('\n')
  return `line ${before.length}, column ${before.at(-1).length + 1}`
}

// Parses the JSONC text; returns every colour leaf with its value's span,
// and every group with the span of its closing brace.
export function scan(text) {
  let index = 0
  const leaves = []
  const groups = []
  const fail = (message) => {
    throw new TokenError(`${message} at ${locate(text, index)}`)
  }
  const skip = () => {
    for (;;) {
      const rest = text.slice(index)
      const space = /^\s+/u.exec(rest)
      if (space) {
        index += space[0].length
        continue
      }
      if (rest.startsWith('//')) {
        const end = text.indexOf('\n', index)
        index = end === -1 ? text.length : end
        continue
      }
      if (rest.startsWith('/*')) {
        const end = text.indexOf('*/', index + 2)
        if (end === -1) {
          fail('unclosed block comment')
        }
        index = end + 2
        continue
      }
      return
    }
  }
  const readString = () => {
    const match = /^"(?:[^"\\\n]|\\.)*"/u.exec(text.slice(index))
    if (!match) {
      fail('expected a string')
    }
    const start = index
    index += match[0].length
    return { end: index, start, value: JSON.parse(match[0]) }
  }
  const readObject = (path) => {
    const open = index
    index += 1
    const keys = []
    skip()
    while (text[index] !== '}') {
      if (text[index] !== '"') {
        fail('expected a key or "}"')
      }
      const { value: key } = readString()
      if (key === '' || key.split('.').includes('')) {
        fail(`empty key segment in "${key}"`)
      }
      if (key === 'from') {
        fail(
          `"from" at ${[...path].join('.') || 'the top'} is reserved for ` +
            'colour expressions, not supported yet'
        )
      }
      keys.push(key)
      skip()
      if (text[index] !== ':') {
        fail('expected ":"')
      }
      index += 1
      skip()
      readValue([...path, key])
      skip()
      if (text[index] === ',') {
        index += 1
        skip()
        continue
      }
      if (text[index] !== '}') {
        fail('expected "," or "}"')
      }
    }
    groups.push({ close: index, keys, open, path })
    index += 1
  }
  const readValue = (path) => {
    if (text[index] === '{') {
      readObject(path)
      return
    }
    if (text[index] === '"') {
      const { end, start, value } = readString()
      if (!HWB.test(value)) {
        throw new TokenError(
          `"${path.join('.')}" holds "${value}", not an hwb() colour, at ${locate(text, start)}`
        )
      }
      leaves.push({ depth: path.length, end, hwb: value, key: path.join('.'), path, start })
      return
    }
    fail(`"${path.join('.')}" must be an hwb() string or a group object`)
  }
  skip()
  if (text[index] !== '{') {
    fail('expected the file to be one object')
  }
  readObject([])
  skip()
  if (index !== text.length) {
    fail('unexpected text after the object')
  }
  const seen = new Map()
  for (const leaf of leaves) {
    if (seen.has(leaf.key)) {
      throw new TokenError(
        `"${leaf.key}" is given twice, at ${locate(text, seen.get(leaf.key))} and ${locate(text, leaf.start)}`
      )
    }
    seen.set(leaf.key, leaf.start)
  }
  return { groups, leaves }
}

export function read(text) {
  return scan(text).leaves.map(({ hwb, key }) => ({ hwb, key }))
}

export function format(text) {
  const { leaves } = scan(text)
  const hasDotted = leaves.some(({ depth, key }) => depth === 1 && key.includes('.'))
  const hasGrouped = leaves.some(({ depth }) => depth > 1)
  if (hasDotted && hasGrouped) {
    return 'mixed'
  }
  return hasDotted ? 'flat' : 'nested'
}

function indentOf(text, at) {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  return /^[ \t]*/u.exec(text.slice(lineStart))[0]
}

// Inserts a member before a group's closing brace, after its last member.
function insertMember(text, group, member) {
  let end = group.close
  while (end > group.open && /\s/u.test(text[end - 1])) {
    end -= 1
  }
  const isEmpty = text[end - 1] === '{'
  const closeIndent = indentOf(text, group.close)
  const lastIndent = isEmpty ? `${closeIndent}  ` : indentOf(text, end)
  const comma = isEmpty || text[end - 1] === ',' ? '' : ','
  return (
    `${text.slice(0, end)}${comma}\n${lastIndent}${member}` +
    `\n${closeIndent}${text.slice(group.close)}`
  )
}

export function write(text, changes) {
  let result = text
  const pending = [...changes]
  // Replace existing values, last first, so earlier spans stay valid.
  const { leaves } = scan(result)
  const byKey = new Map(leaves.map((leaf) => [leaf.key, leaf]))
  const replaced = pending
    .filter(({ key }) => byKey.has(key))
    .map((change) => ({ ...change, leaf: byKey.get(change.key) }))
    .toSorted((left, right) => right.leaf.start - left.leaf.start)
  for (const { hwb, key, leaf } of replaced) {
    if (!HWB.test(hwb)) {
      throw new TokenError(`"${key}": "${hwb}" is not an hwb() colour`)
    }
    result = result.slice(0, leaf.start) + JSON.stringify(hwb) + result.slice(leaf.end)
  }
  // Add the keys the file lacks, one at a time, rescanning between.
  const added = pending.filter(({ key }) => !byKey.has(key))
  for (const { hwb, key } of added) {
    if (!HWB.test(hwb)) {
      throw new TokenError(`"${key}": "${hwb}" is not an hwb() colour`)
    }
    const { groups } = scan(result)
    const root = groups.find(({ path }) => path.length === 0)
    const isNested = format(result) !== 'flat'
    const [head, ...rest] = key.split('.')
    if (!isNested || rest.length === 0) {
      result = insertMember(result, root, `${JSON.stringify(key)}: ${JSON.stringify(hwb)}`)
      continue
    }
    const group = groups.find(({ path }) => path.length === 1 && path[0] === head)
    const member = `${JSON.stringify(rest.join('.'))}: ${JSON.stringify(hwb)}`
    if (group) {
      result = insertMember(result, group, member)
      continue
    }
    const indent = indentOf(result, root.close) + '  '
    result = insertMember(
      result,
      root,
      `${JSON.stringify(head)}: {\n${indent}  ${member}\n${indent}}`
    )
  }
  scan(result)
  return result
}

export function create(tokens, { isFlat = false } = {}) {
  for (const { hwb, key } of tokens) {
    if (!HWB.test(hwb)) {
      throw new TokenError(`"${key}": "${hwb}" is not an hwb() colour`)
    }
  }
  if (isFlat) {
    const lines = tokens.map(({ hwb, key }) => `  ${JSON.stringify(key)}: ${JSON.stringify(hwb)}`)
    return `{\n${HEADER}${lines.join(',\n')}\n}\n`
  }
  const groups = new Map()
  const blocks = []
  for (const { hwb, key } of tokens) {
    const [head, ...rest] = key.split('.')
    if (rest.length === 0) {
      blocks.push(`  ${JSON.stringify(head)}: ${JSON.stringify(hwb)}`)
      continue
    }
    if (!groups.has(head)) {
      const members = []
      groups.set(head, members)
      blocks.push(members)
    }
    groups.get(head).push(`    ${JSON.stringify(rest.join('.'))}: ${JSON.stringify(hwb)}`)
  }
  const body = blocks.map((block) => {
    if (typeof block === 'string') {
      return block
    }
    const head = [...groups].find(([, members]) => members === block)[0]
    return `  ${JSON.stringify(head)}: {\n${block.join(',\n')}\n  }`
  })
  const text = `{\n${HEADER}${body.join(',\n')}\n}\n`
  scan(text)
  return text
}

function main([mode, file, input, ...flags]) {
  const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
  switch (mode) {
    case 'read':
      return JSON.stringify(read(readFileSync(file, 'utf8')), undefined, 2)
    case 'format':
      return JSON.stringify(format(readFileSync(file, 'utf8')))
    case 'write': {
      const text = write(readFileSync(file, 'utf8'), readJson(input))
      writeFileSync(file, text)
      return JSON.stringify(read(text), undefined, 2)
    }
    case 'create': {
      if (existsSync(file)) {
        throw new TokenError(`${file} exists; use write to change it`)
      }
      const text = create(readJson(input), { isFlat: flags.includes('--flat') })
      writeFileSync(file, text)
      return JSON.stringify(read(text), undefined, 2)
    }
    default:
      throw new TokenError('usage: tokens.mjs read|format|write|create <tokenFile> [input.json] [--flat]')
  }
}

const isMain =
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  try {
    console.log(main(process.argv.slice(2)))
  } catch (error) {
    if (error instanceof TokenError) {
      console.error(`tokens.mjs: ${error.message}`)
      process.exit(1)
    }
    throw error
  }
}
