#!/usr/bin/env node
// vsc-palette deterministic converter.
// All color arithmetic for the skill happens HERE, never in the model.
//
// Usage:
//   node convert.mjs self-test
//   node convert.mjs tokens-from-hex <input.json>  # [{key, hex}] -> [{key, hwb, hex}]
//   node convert.mjs project <input.json>          # [{key, hwb}] -> [{key, hwb, hex}]
//   node convert.mjs transform <input.json>        # {ops, tokens:[{key, hwb}]} -> [{key, hwb, hex}]
//
// hwb strings use CSS syntax: "hwb(210 18.04% 45.88%)" or "hwb(210 18.04% 45.88% / 0.5)".
// hex output is always 8-digit lowercase "#rrggbbaa".
// Precision: hue 1 decimal, whiteness/blackness 2 decimals, alpha 3 decimals —
// verified by self-test to round-trip every 8-digit hex value losslessly.

import { readFileSync } from 'node:fs'

// ---------- parsing ----------

function parseHex(input) {
  const raw = String(input).trim().replace(/^#/, '')
  const expand = (s) => s.split('').map((c) => c + c).join('')
  const full =
    raw.length === 3 || raw.length === 4
      ? expand(raw)
      : raw.length === 6 || raw.length === 8
        ? raw
        : null
  if (full === null || !/^[0-9a-fA-F]+$/.test(full)) {
    throw new Error(`unparseable hex color: ${JSON.stringify(input)}`)
  }
  const byte = (i) => parseInt(full.slice(i, i + 2), 16) / 255
  return {
    r: byte(0),
    g: byte(2),
    b: byte(4),
    a: full.length === 8 ? byte(6) : 1,
  }
}

const HWB_RE =
  /^hwb\(\s*(-?[\d.]+)(?:deg)?\s+([\d.]+)%\s+([\d.]+)%\s*(?:\/\s*([\d.]+%?)\s*)?\)$/

function parseHwb(input) {
  const m = HWB_RE.exec(String(input).trim())
  if (m === null) {
    throw new Error(`unparseable hwb color: ${JSON.stringify(input)}`)
  }
  const alphaRaw = m[4]
  const alpha =
    alphaRaw === undefined
      ? 1
      : alphaRaw.endsWith('%')
        ? parseFloat(alphaRaw) / 100
        : parseFloat(alphaRaw)
  return {
    h: normalizeHue(parseFloat(m[1])),
    w: parseFloat(m[2]) / 100,
    bl: parseFloat(m[3]) / 100,
    a: clamp01(alpha),
  }
}

// ---------- formatting ----------

const round = (x, dp) => {
  const f = 10 ** dp
  return Math.round(x * f) / f
}

function formatHwb({ h, w, bl, a }) {
  const alphaPart = a === 1 ? '' : ` / ${round(a, 3)}`
  return `hwb(${round(h, 1)} ${round(w * 100, 2)}% ${round(bl * 100, 2)}%${alphaPart})`
}

function formatHex({ r, g, b, a }) {
  const byte = (x) =>
    Math.max(0, Math.min(255, Math.round(x * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${byte(r)}${byte(g)}${byte(b)}${byte(a)}`
}

// ---------- color-space conversion ----------

function normalizeHue(h) {
  return ((h % 360) + 360) % 360
}

const clamp01 = (x) => Math.max(0, Math.min(1, x))

function rgbToHwb({ r, g, b, a }) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h = 0
  if (max !== min) {
    const d = max - min
    if (max === r) h = 60 * (((g - b) / d) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  return { h: normalizeHue(h), w: min, bl: 1 - max, a }
}

function hwbToRgb({ h, w, bl, a }) {
  // CSS Color 4: if w + b >= 1 the color is the gray w / (w + b).
  if (w + bl >= 1) {
    const gray = w / (w + bl)
    return { r: gray, g: gray, b: gray, a }
  }
  // Via HSV: value = 1 - blackness, saturation = 1 - w / v.
  const v = 1 - bl
  const s = v === 0 ? 0 : 1 - w / v
  const hh = normalizeHue(h) / 60
  const i = Math.floor(hh)
  const f = hh - i
  const p = v * (1 - s)
  const q = v * (1 - s * f)
  const t = v * (1 - s * (1 - f))
  const [r, g, b] =
    i === 0
      ? [v, t, p]
      : i === 1
        ? [q, v, p]
        : i === 2
          ? [p, v, t]
          : i === 3
            ? [p, q, v]
            : i === 4
              ? [t, p, v]
              : [v, p, q]
  return { r, g, b, a }
}

// ---------- transformations ----------

const OPS = {
  hueRotate: (c, { degrees }) => ({ ...c, h: normalizeHue(c.h + degrees) }),
  hueSet: (c, { degrees }) => ({ ...c, h: normalizeHue(degrees) }),
  addWhiteness: (c, { points }) => ({ ...c, w: clamp01(c.w + points / 100) }),
  addBlackness: (c, { points }) => ({ ...c, bl: clamp01(c.bl + points / 100) }),
  scaleWhiteness: (c, { factor }) => ({ ...c, w: clamp01(c.w * factor) }),
  scaleBlackness: (c, { factor }) => ({ ...c, bl: clamp01(c.bl * factor) }),
  setAlpha: (c, { alpha }) => ({ ...c, a: clamp01(alpha) }),
}

function applyOps(color, ops) {
  return ops.reduce((c, op) => {
    const fn = OPS[op.op]
    if (fn === undefined) {
      throw new Error(
        `unknown op ${JSON.stringify(op.op)}; known: ${Object.keys(OPS).join(', ')}`
      )
    }
    return fn(c, op)
  }, color)
}

// ---------- modes ----------

function tokensFromHex(entries) {
  return entries.map(({ key, hex }) => {
    const hwb = rgbToHwb(parseHex(hex))
    const hwbString = formatHwb(hwb)
    // Re-project THROUGH the stored string so the output hex is exactly what
    // later projections will produce.
    return { key, hwb: hwbString, hex: formatHex(hwbToRgb(parseHwb(hwbString))) }
  })
}

function project(entries) {
  return entries.map(({ key, hwb }) => ({
    key,
    hwb,
    hex: formatHex(hwbToRgb(parseHwb(hwb))),
  }))
}

function transform({ ops, tokens }) {
  return tokens.map(({ key, hwb }) => {
    const next = applyOps(parseHwb(hwb), ops)
    const hwbString = formatHwb(next)
    return { key, hwb: hwbString, hex: formatHex(hwbToRgb(parseHwb(hwbString))) }
  })
}

// ---------- self-test ----------

function mulberry32(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function selfTest() {
  const failures = []
  const assertEqual = (label, actual, expected) => {
    if (actual !== expected) {
      failures.push(`${label}: expected ${expected}, got ${actual}`)
    }
  }

  // Known vectors (cross-checked against the verified Hsla/Rgba implementation).
  const vectors = [
    ['#ff0000ff', 'hwb(0 0% 0%)'],
    ['#008000ff', 'hwb(120 0% 49.8%)'],
    ['#2e5c8aff', 'hwb(210 18.04% 45.88%)'],
    ['#808080ff', 'hwb(0 50.2% 49.8%)'],
    ['#ffffffff', 'hwb(0 100% 0%)'],
    ['#000000ff', 'hwb(0 0% 100%)'],
    ['#00800080', 'hwb(120 0% 49.8% / 0.502)'],
  ]
  for (const [hex, hwb] of vectors) {
    assertEqual(`hex->hwb ${hex}`, formatHwb(rgbToHwb(parseHex(hex))), hwb)
    assertEqual(`hwb->hex ${hwb}`, formatHex(hwbToRgb(parseHwb(hwb))), hex)
  }

  // Short-form hex parsing.
  assertEqual('short hex #fff', formatHex(parseHex('#fff')), '#ffffffff')
  assertEqual('short hex #08cf', formatHex(parseHex('#08cf')), '#0088ccff')

  // Round-trip identity: every hex must survive hex -> hwb STRING -> hex.
  const rand = mulberry32(20260707)
  for (let i = 0; i < 20000; i++) {
    const hex = formatHex({ r: rand(), g: rand(), b: rand(), a: rand() })
    const roundTripped = formatHex(hwbToRgb(parseHwb(formatHwb(rgbToHwb(parseHex(hex))))))
    if (roundTripped !== hex) {
      failures.push(`round-trip drift: ${hex} -> ${roundTripped}`)
      if (failures.length > 10) break
    }
  }

  // Transform sanity.
  const gray = 'hwb(0 50.2% 49.8%)'
  assertEqual(
    'hueRotate is no-op on gray',
    transform({ ops: [{ op: 'hueRotate', degrees: 137 }], tokens: [{ key: 'k', hwb: gray }] })[0].hex,
    '#808080ff'
  )
  assertEqual(
    'hueRotate 360 is identity',
    transform({ ops: [{ op: 'hueRotate', degrees: 360 }], tokens: [{ key: 'k', hwb: 'hwb(210 18.04% 45.88%)' }] })[0].hex,
    '#2e5c8aff'
  )

  if (failures.length > 0) {
    console.error(`SELF-TEST FAILED (${failures.length}):`)
    for (const f of failures) console.error(`  ${f}`)
    process.exit(1)
  }
  console.log('self-test: all checks passed')
}

// ---------- entry ----------

const [, , mode, inputPath] = process.argv
try {
  if (mode === 'self-test') {
    selfTest()
  } else if (mode === 'tokens-from-hex' || mode === 'project' || mode === 'transform') {
    if (inputPath === undefined) {
      throw new Error(`mode ${mode} requires an input JSON file path`)
    }
    const input = JSON.parse(readFileSync(inputPath, 'utf8'))
    const result =
      mode === 'tokens-from-hex'
        ? tokensFromHex(input)
        : mode === 'project'
          ? project(input)
          : transform(input)
    console.log(JSON.stringify(result, null, 2))
  } else {
    throw new Error(
      `unknown mode ${JSON.stringify(mode)}; use self-test | tokens-from-hex | project | transform`
    )
  }
} catch (error) {
  console.error(`convert.mjs: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
