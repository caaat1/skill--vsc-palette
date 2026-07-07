---
name: vsc-palette
description: Design-token pipeline for VS Code workbench.colorCustomizations — transform a project's whole color identity in sync (retint, darken, mute) via natural-language intent. HWB tokens in .vscode/palette.hwb.jsonc are the source of truth; hex in settings.json is a projection. Use when the user wants to change, rotate, retint, or harmonize VS Code workbench colors, set up a per-project color identity, or reconcile hand-tweaked colors.
---

# vsc-palette — agentic design-token pipeline for VS Code theming

Transforms all `workbench.colorCustomizations` colors **in sync** so the
palette keeps its internal harmony. Tokens (CSS `hwb()` strings) live in
`.vscode/palette.hwb.jsonc` — the single source of truth. Hex values in
settings.json are a one-way projection, never read back except to detect
drift.

## Constitutional rules

1. **Never compute, estimate, or "fix up" a color value yourself.** Every
   hwb and hex value you write comes verbatim from `scripts/convert.mjs`
   output. No exceptions, including "obvious" ones like rounding or copying
   a gray.
2. **Never write without explicit user consent** to the concrete before/after
   result (see Confirm).
3. **Touch only color values.** Comments, formatting, key order, and every
   other setting in settings.json are preserved by making value-level string
   replacements only — never rewrite or re-serialize the file.
4. Theme-scoped blocks (`"[Theme Name]": { ... }`) inside colorCustomizations
   are **out of scope** unless the user explicitly asks; if present, say so
   and leave them untouched.

## Files

- Target: the project's `.vscode/settings.json` (ask before operating on
  user-level settings instead).
- Tokens: `.vscode/palette.hwb.jsonc`, committed, keys mirroring the
  colorCustomizations keys one-to-one. Format:

```jsonc
{
  // Source of truth for workbench.colorCustomizations (vsc-palette skill).
  // Edit here (or via the skill), then project; hex in settings.json is generated.
  "statusBar.background": "hwb(204.1 0% 20%)",
  "statusBar.foreground": "hwb(0 100% 0%)"
}
```

## Converter

`node scripts/convert.mjs <mode> [input.json]` (path relative to this skill's
directory; zero dependencies). Modes:

- `self-test` — known vectors + 20k round-trip identity checks.
- `tokens-from-hex` — `[{key, hex}]` → `[{key, hwb, hex}]` (bootstrap).
- `project` — `[{key, hwb}]` → `[{key, hwb, hex}]` (for drift check & write).
- `transform` — `{ops: [...], tokens: [{key, hwb}]}` → `[{key, hwb, hex}]`.

Ops: `hueRotate{degrees}`, `hueSet{degrees}`, `addWhiteness{points}`,
`addBlackness{points}`, `scaleWhiteness{factor}`, `scaleBlackness{factor}`,
`setAlpha{alpha}`. Write input JSON to your scratchpad, not the project.

Hex output is always 8-digit lowercase `#rrggbbaa`. If the target file uses a
different hex style, still write 8-digit (mention it once in the report).

## Workflow

**0. Self-test.** Run `node scripts/convert.mjs self-test` once per session
before trusting any output. If it fails, stop and report — do not proceed.

**1. Read state.** Extract every plain `"key": "#hex"` pair from
`workbench.colorCustomizations`. Read the token file if it exists.

**2. Bootstrap** (no token file yet): run `tokens-from-hex` on the extracted
pairs, write `.vscode/palette.hwb.jsonc` with the header comment shown above,
and add a one-line breadcrumb comment directly above
`"workbench.colorCustomizations"` in settings.json:
`// Projected from .vscode/palette.hwb.jsonc — edit there or via the vsc-palette skill`.
Conversion is lossless (self-test guarantees round-trip identity); say so.

**3. Reconcile** (token file exists): run `project` on the tokens and compare
each hex (case-insensitive; normalize 3/4/6-digit forms to 8) against
settings.json. On mismatch, show a table (key, token projection, actual hex)
and ask per divergent key — **adopt** the hand-tweak into the token
(`tokens-from-hex` on that hex) or **revert** to the token's projection.
Never proceed onto unreconciled state. Keys present in one file but not the
other: report, then add (adopt) or offer removal.

**4. Interpret intent.** Translate the user's request into converter ops and
scope. State the translation plainly, e.g. *"warmer and slightly muted" →
`hueRotate -20°` + `addWhiteness 5` on all 18 keys*. Scoping guidance:

- Hue ops don't change achromatic colors (whiteness + blackness ≥ 100%) —
  no need to exclude grays for correctness, but exclude them anyway to keep
  their stored hue meaningful.
- If the user names surfaces ("just the status bar"), scope to matching keys.
- Ops apply to the tokens you pass; scoping is your selection, the script
  transforms everything it receives.

**5. Transform & confirm.** Run `transform`. Present a before/after table:
key, old hex → new hex, old hwb → new hwb, plus the intent translation from
step 4. Ask for consent to write. This is consent to act on interpreted
intent — the arithmetic is the script's and needs no human verification.

**6. Write.** For each changed color:

- settings.json: replace old hex with new hex **at the specific key's line**.
  CAUTION — duplicate hex values across keys are common (`#3c3c3cff` twice):
  when the transform covers all duplicates identically, `replace_all` is
  safe; when scoped, include the key in the match
  (`"titleBar.border": "#3c3c3cff"`) so only the scoped occurrence changes.
- Token file: update the changed `hwb()` strings the same way.
- Keep the breadcrumb comment intact.

**7. Verify.** Re-read settings.json, re-run `project` on the updated tokens,
and confirm every projected hex now matches the file. Report: what changed
(count + notable hue/family shifts), confirmation that verify passed, and
any keys deliberately left alone (grays under hue ops, theme-scoped blocks).

## Notes

- Precision: hue 1 decimal, whiteness/blackness 2 decimals, alpha 3 —
  self-test proves this round-trips every 8-digit hex losslessly, so repeated
  transforms accumulate zero quantization drift.
- Alpha is never touched unless the user asks (`setAlpha`).
- The user may hand-edit the token file between runs; that's a supported
  editing surface — reconcile treats tokens as desired state.
