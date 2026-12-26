# Working on @kidlib/web-audio

## Toolchain

- This project uses [Vite+](https://viteplus.dev/guide/) (`vp`). `vp <name>` runs a built-in; `vpr <script>` runs a `package.json` script.
- Run `vp install` in a fresh worktree or after pulling changes.
- Run `vp check && vp test` before pushing, plus `vpr test:browser` for worklet or audio changes.

## Glossary

When renaming a glossary term, grep case-insensitively for the plain word across local variables, test helpers, comments, and `docs/` (not just class or property names) before finishing.

## Changelog

Never edit `CHANGELOG.md`; it is release history generated from changesets. Describe changes in a `.changeset/` entry instead.

## SamplePlayer API boundary

Review compatibility at the exported `SamplePlayer` API, including its consumer-facing events. The sample-player worklet registration, AudioParams, and port messages are internal. Direct use of the processor is unsupported. Flag worklet changes when they affect the public API or behavior.

## DSP

Keep generic DSP reusable and independent of individual processors.
Define a minimal reusable contract before implementing per-voice effect tails or similar cross-cutting voice-lifecycle rules rather than ad-hoc per-effect workarounds ([#239](https://github.com/KristinnRoach/web-audio/issues/239)).

## New sound features

Ear-test first: build the smallest audible prototype (engine only, one control, no tests, docs or changeset) and get a listen before wiring the API, tests and docs.

## Git hygiene

Check `git branch --show-current` before starting unrelated work so new code does not accidentally depend on an unmerged feature branch.
