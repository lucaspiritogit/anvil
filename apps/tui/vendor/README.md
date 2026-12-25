# Vendored code

Two crates from [Grok Build](https://github.com/xai-org/grok-build) at commit `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8`, Copyright 2023-2026 xAI, under the Apache License 2.0 in [`LICENSE`](LICENSE). Anvil is not made, endorsed or supported by xAI.

Changed files say so on their first line. Neither crate opens files, starts programs or uses the network.

## xai-grok-markdown

Streaming markdown renderer. Changes:

- Removed Mermaid diagrams, LaTeX and its delimiters, the Swift grammar with its build script, the Tokyo Night theme, and the tests, benchmarks, fuzz targets and extra programs. Math is no longer parsed.
- `events.rs` holds the parser options and event filter from `xai-grok-markdown-core`, so that crate is not needed.
- The syntax set comes from `two-face` and is public.
- `colors.rs` has a new `terminal_color_level`, and the colour conversions are public.

## xai-ratatui-textarea

Multi-line text editor. Changes:

- `textarea.rs` draws its own small scrollbar in place of the `tui-scrollbar` crate.
- Removed debug logging and the tests.
