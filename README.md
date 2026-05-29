# PatchPilot - AI PR Review Assistant Demo

PatchPilot is a lightweight demo for the "AI PR Review Assistant" topic. It helps reviewers triage a GitHub Pull Request by summarizing changes, identifying risky areas, and generating a review comment with concrete suggestions.

## Run

```bash
python3 -m http.server 4173
```

Then open:

```text
http://127.0.0.1:4173
```

The demo has no build step and no external frontend dependencies.

## Demo Flow

1. Paste a public GitHub PR URL in the input.
2. Click `Analyze`.
3. If the GitHub API request succeeds, PatchPilot performs metadata and filename-level triage.
4. If the request fails or the PR is private, PatchPilot falls back to built-in sample data so the demo remains presentable.
5. Switch between `Overview`, `Findings`, `Review Comment`, and `System Design`.
6. Copy generated findings or the final review comment.

## Implemented Features

- PR change summary
- Risk score and confidence display
- Risk finding cards with severity, affected file, evidence, and suggested fix
- Review comment generation
- Analysis modes: balanced, strict, fast
- Model strategy selector
- Context pipeline and quality-control explanation
- Responsive desktop and mobile layout

## Design Notes

The intended production system would use a model cascade:

- A fast model ranks files by risk, ownership, diff size, and test coverage.
- A stronger reasoning model reviews high-risk patches with nearby symbols, tests, and dependency context.
- Findings are deduplicated and only surfaced when they include severity, evidence, and an actionable fix.
- Human approval remains in the loop before posting comments back to GitHub.

## Files

- `index.html` - application shell
- `styles.css` - responsive UI styling
- `app.js` - PR URL parsing, GitHub API fetch, heuristic analysis, rendering, generated comments
