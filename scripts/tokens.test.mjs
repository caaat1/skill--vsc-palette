import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { create, format, read, write } from './tokens.mjs'

const border = 'hwb(85 7.44% 84.31%)'
const tabs = 'hwb(85 13.59% 73.33%)'
const side = 'hwb(85 9.45% 79.87%)'
const white = 'hwb(0 100% 0%)'

const flat = `{
  // a comment
  "editorGroupHeader.border": "${border}",
  "editorGroupHeader.noTabsBackground": "${border}",
  "sideBar.background": "${side}",
  "foreground": "${white}"
}
`
const nested = `{
  /* a block comment */
  "editorGroupHeader": {
    "border": "${border}",
    "noTabsBackground": "${border}", // trailing note
  },
  "sideBar": { "background": "${side}" },
  "foreground": "${white}",
}
`
const mixed = `{
  "editorGroupHeader": {
    "border": "${border}",
    "noTabsBackground": "${border}"
  },
  "sideBar.background": "${side}",
  "foreground": "${white}"
}
`
const expected = [
  { hwb: border, key: 'editorGroupHeader.border' },
  { hwb: border, key: 'editorGroupHeader.noTabsBackground' },
  { hwb: side, key: 'sideBar.background' },
  { hwb: white, key: 'foreground' },
]

test('flat, nested and mixed files read to the same tokens', () => {
  assert.deepEqual(read(flat), expected)
  assert.deepEqual(read(nested), expected)
  assert.deepEqual(read(mixed), expected)
})

test('the form is told from the file itself', () => {
  assert.equal(format(flat), 'flat')
  assert.equal(format(nested), 'nested')
  assert.equal(format(mixed), 'mixed')
  assert.equal(format(`{ "foreground": "${white}" }`), 'nested')
})

test('malformed files are refused with the place', () => {
  const cases = {
    array: '{ "a": ["hwb(0 0% 0%)"] }',
    expression: '{ "statusBar": { "background": { "from": "base" } } }',
    notColour: '{ "statusBar.background": "#ffffff" }',
    number: '{ "a": 1 }',
    pathTwice: `{ "a.b": "${white}", "a": { "b": "${white}" } }`,
    trailingText: `{ "a": "${white}" } x`,
  }
  const messages = Object.fromEntries(
    Object.entries(cases).map(([name, text]) => {
      try {
        read(text)
        return [name, 'accepted']
      } catch (error) {
        return [name, error.message]
      }
    })
  )
  assert.match(messages.array, /must be an hwb\(\) string or a group object/u)
  assert.match(messages.expression, /reserved for colour expressions/u)
  assert.match(messages.notColour, /not an hwb\(\) colour/u)
  assert.match(messages.number, /must be an hwb\(\) string/u)
  assert.match(messages.pathTwice, /"a\.b" is given twice/u)
  assert.match(messages.trailingText, /unexpected text after the object/u)
  for (const message of Object.values(messages)) {
    assert.match(message, /line \d+, column \d+/u)
  }
})

test('a write changes only the named key, though its value repeats', () => {
  const key = 'editorGroupHeader.noTabsBackground'
  const changed = write(nested, [{ hwb: tabs, key }])
  assert.deepEqual(read(changed), [expected[0], { hwb: tabs, key }, ...expected.slice(2)])
  assert.equal(
    changed,
    nested.replace(`"noTabsBackground": "${border}"`, `"noTabsBackground": "${tabs}"`)
  )
})

test('a write keeps the flat form and its comments', () => {
  const changed = write(flat, [{ hwb: tabs, key: 'sideBar.background' }])
  assert.equal(changed, flat.replace(`"${side}"`, `"${tabs}"`))
})

test('a write adds a missing key to its group, a new group, or a flat file', () => {
  const additions = [
    { hwb: tabs, key: 'editorGroupHeader.tabsBackground' },
    { hwb: side, key: 'statusBar.background' },
  ]
  const toNested = write(nested, additions)
  assert.deepEqual(read(toNested), [
    expected[0],
    expected[1],
    additions[0],
    expected[2],
    expected[3],
    additions[1],
  ])
  assert.equal(format(toNested), 'nested')
  assert.match(toNested, /"statusBar": \{\n\s+"background": /u)
  const toFlat = write(flat, additions)
  assert.deepEqual(read(toFlat), [...expected, ...additions])
  assert.equal(format(toFlat), 'flat')
})

test('a write refuses a value that is not an hwb() colour', () => {
  assert.throws(() => write(flat, [{ hwb: '#ffffff', key: 'sideBar.background' }]), /not an hwb\(\) colour/u)
})

test('a new file is nested by default, flat on request, and reads back', () => {
  const nestedFile = create(expected)
  assert.deepEqual(read(nestedFile), expected)
  assert.equal(format(nestedFile), 'nested')
  assert.match(nestedFile, /"editorGroupHeader": \{\n {4}"border": /u)
  const flatFile = create(expected, { isFlat: true })
  assert.deepEqual(read(flatFile), expected)
  assert.equal(format(flatFile), 'flat')
})

test('run as a command, it answers', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tokens-'))
  const file = path.join(directory, 'tokens.jsonc')
  writeFileSync(file, nested)
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('tokens.mjs', import.meta.url)), 'format', file], {
    encoding: 'utf8',
  })
  assert.equal(output.trim(), '"nested"')
})
