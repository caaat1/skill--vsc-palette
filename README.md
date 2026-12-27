# vsc-palette

> **Superseded and archived.** Its successor is
> [hwb-workbench](https://github.com/caaat1/npm--workbench-color-customizations--hwb),
> which keeps the palette as typed TypeScript and has a Claude skill of its
> own, including the move from this skill's token file.

An Agent Skill implementing a **design-token pipeline for VS Code workbench
theming** — agent-orchestrated, with deterministic tool execution and drift
reconciliation.

Change a project's whole VS Code color identity with one sentence — *"shift
everything to teal"*, *"warmer and slightly muted"* — while the palette keeps
its internal harmony. Born from the multi-window problem: several projects
open at once, each needing its own recognizable workbench colors.

## How it works

- A token file under `.vscode` (by house layout
  `.vscode/settings/workbench.colorCustomizations.hwb.jsonc`) holds the
  palette as CSS `hwb()` design tokens — the committed **single source of
  truth**, human-readable and hand-editable. It nests each colour ID under
  its prefix (`"statusBar": { "background": … }`); flat files keyed by the
  full ID (`"statusBar.background"`) read too. `scripts/tokens.mjs` reads
  and writes either form by key path, keeping comments and order.
- The hex values in `settings.json` `workbench.colorCustomizations` are a
  **one-way projection** of the tokens, updated by surgical value-level edits
  that preserve every comment and formatting choice.
- The agent orchestrates: interprets intent into parametric transforms,
  detects and reconciles drift (hand-tweaked hex vs. tokens), and asks for
  consent before writing.
- All color arithmetic runs in `scripts/convert.mjs` — zero-dependency
  Node, float precision end to end, self-testing (known vectors + 20,000
  round-trip identity checks). The agent is constitutionally barred from
  computing color values itself.

Token precision (hue 0.1°, whiteness/blackness 0.01%) round-trips every
8-digit hex value losslessly — repeated transforms accumulate **zero**
quantization drift.

## Install

Junction (or copy) this folder into your agent's skills directory:

```powershell
New-Item -ItemType Junction -Path "$env:USERPROFILE\.claude\skills\vsc-palette" -Target "<path-to-this-repo>"
```

Then, in a project with `workbench.colorCustomizations` in its
`.vscode/settings.json`, tell the agent things like:

- "set this project's workbench hue to 270"
- "rotate all workbench colors +40 degrees"
- "make the workbench colors warmer and a bit darker"
- "I tweaked a color by hand — reconcile the palette"

First run bootstraps the token file from your existing hex values
(losslessly). Everything after that is transform → confirm → write.

## Converter CLI (usable standalone)

```text
node scripts/convert.mjs self-test
node scripts/convert.mjs tokens-from-hex in.json   # [{key, hex}] -> [{key, hwb, hex}]
node scripts/convert.mjs project in.json           # [{key, hwb}] -> [{key, hwb, hex}]
node scripts/convert.mjs transform in.json         # {ops, tokens} -> [{key, hwb, hex}]
```

Ops: `hueRotate{degrees}` `hueSet{degrees}` `addWhiteness{points}`
`addBlackness{points}` `scaleWhiteness{factor}` `scaleBlackness{factor}`
`setAlpha{alpha}`
