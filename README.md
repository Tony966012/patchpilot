# PatchPilot - AI PR Review Assistant

PatchPilot helps reviewers triage a GitHub Pull Request by fetching PR metadata, reading changed files and patches, identifying risky line-level changes, and generating actionable review comments.

## Run

Static demo mode:

```bash
python3 -m http.server 4173
```

Backend mode with real GitHub diff fetching:

```bash
npm start
```

Then open:

```text
http://127.0.0.1:4173
```

The app has no external npm dependencies. Node 20+ is recommended.

## Optional AI Mode

Set an OpenAI API key before starting the server:

```bash
OPENAI_API_KEY=your_key_here npm start
```

Optional environment variables:

```bash
OPENAI_MODEL=gpt-4.1
GITHUB_TOKEN=your_github_token_for_private_or_rate_limited_prs
PORT=4173
```

Without `OPENAI_API_KEY`, PatchPilot still fetches GitHub PR diffs and performs heuristic line-level review. Without backend mode, the frontend falls back to the original static demo behavior.

## Demo Flow

1. Paste a public GitHub PR URL in the input.
2. Click `Analyze`.
3. In backend mode, PatchPilot fetches PR metadata and changed file patches from GitHub.
4. If `OPENAI_API_KEY` is set, PatchPilot asks the model for structured review output.
5. If AI review fails or is not configured, PatchPilot uses heuristic diff analysis.
6. If the backend or GitHub request is unavailable, PatchPilot falls back to built-in sample data so the demo remains presentable.
7. Switch between `Overview`, `Findings`, `Review Comment`, and `System Design`.
8. Copy generated findings or the final review comment.

## Implemented Features

- PR change summary
- Risk score and confidence display
- Real GitHub PR metadata and changed file patch fetching
- Line-level changed-code extraction from unified diff hunks
- AI model review through the OpenAI Responses API when configured
- Heuristic fallback when no API key is available
- Risk finding cards with severity, affected file, line number, evidence, and suggested fix
- Review comment generation
- Analysis modes: balanced, strict, fast
- Model strategy selector
- Context pipeline and quality-control explanation
- Responsive desktop and mobile layout

## Design Notes

The production design uses a model cascade:

- A fast model ranks files by risk, ownership, diff size, and test coverage.
- A stronger reasoning model reviews high-risk patches with nearby symbols, tests, and dependency context.
- Findings are deduplicated and only surfaced when they include severity, evidence, and an actionable fix.
- Human approval remains in the loop before posting comments back to GitHub.

## Files

- `index.html` - application shell
- `styles.css` - responsive UI styling
- `app.js` - PR URL parsing, GitHub API fetch, heuristic analysis, rendering, generated comments
- `server.js` - static server, GitHub API integration, OpenAI review endpoint, heuristic fallback
- `package.json` - Node run scripts
