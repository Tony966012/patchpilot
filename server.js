import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT ?? 4173);
const openaiModel = process.env.OPENAI_MODEL ?? "gpt-4.1";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (req.method === "POST" && url.pathname === "/api/analyze") {
      await handleAnalyze(req, res);
      return;
    }

    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    await serveStatic(url.pathname, res);
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: "Unexpected server error" });
  }
}).listen(port, () => {
  console.log(`PatchPilot running at http://127.0.0.1:${port}`);
});

async function handleAnalyze(req, res) {
  const body = await readJsonBody(req);
  const parsed = parsePrUrl(body.prUrl);
  if (!parsed) {
    sendJson(res, 400, { error: "Use a GitHub PR URL like https://github.com/owner/repo/pull/123" });
    return;
  }

  const { pr, files } = await fetchPullRequest(parsed);
  const context = buildReviewContext(pr, files, body.mode ?? "balanced");
  const heuristicReview = analyzeWithHeuristics(context);

  if (!process.env.OPENAI_API_KEY) {
    sendJson(res, 200, {
      ...heuristicReview,
      source: "github-heuristic",
      model: "No OPENAI_API_KEY configured",
    });
    return;
  }

  try {
    const aiReview = await analyzeWithOpenAI(context);
    sendJson(res, 200, {
      ...normalizeReview(aiReview, heuristicReview),
      source: "openai",
      model: openaiModel,
    });
  } catch (error) {
    console.error("OpenAI review failed:", error);
    sendJson(res, 200, {
      ...heuristicReview,
      source: "github-heuristic-fallback",
      model: `${openaiModel} failed; heuristic fallback used`,
    });
  }
}

async function serveStatic(pathname, res) {
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const safePath = normalize(requestedPath).replace(/^(\.\.[/\\])+/, "");
  const absolutePath = join(rootDir, safePath);
  if (!absolutePath.startsWith(rootDir)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  try {
    const content = await readFile(absolutePath);
    res.writeHead(200, { "Content-Type": mimeTypes[extname(absolutePath)] ?? "application/octet-stream" });
    res.end(content);
  } catch {
    sendText(res, 404, "Not found");
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        req.destroy();
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function parsePrUrl(prUrl) {
  const match = String(prUrl ?? "").trim().match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2], pull: match[3] };
}

async function fetchPullRequest({ owner, repo, pull }) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "PatchPilot-Demo",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const apiBase = `https://api.github.com/repos/${owner}/${repo}/pulls/${pull}`;
  const [prResponse, filesResponse] = await Promise.all([
    fetch(apiBase, { headers }),
    fetch(`${apiBase}/files?per_page=100`, { headers }),
  ]);

  if (!prResponse.ok || !filesResponse.ok) {
    throw new Error(`GitHub API failed: PR ${prResponse.status}, files ${filesResponse.status}`);
  }

  return {
    pr: await prResponse.json(),
    files: await filesResponse.json(),
  };
}

function buildReviewContext(pr, files, mode) {
  const normalizedFiles = files.map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    patch: file.patch ?? "",
    changedLines: extractChangedLines(file.patch ?? "").slice(0, 60),
  }));

  return {
    mode,
    pr: {
      title: pr.title,
      body: pr.body ?? "",
      author: pr.user?.login ?? "unknown",
      base: pr.base?.ref ?? "",
      head: pr.head?.ref ?? "",
      commits: pr.commits,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changed_files,
      url: pr.html_url,
    },
    files: normalizedFiles,
  };
}

function extractChangedLines(patch) {
  const lines = [];
  let newLine = 0;

  for (const line of patch.split("\n")) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }

    if (line.startsWith("+") && !line.startsWith("+++")) {
      lines.push({ line: newLine, content: line.slice(1) });
      newLine += 1;
      continue;
    }

    if (!line.startsWith("-")) {
      newLine += 1;
    }
  }

  return lines;
}

function analyzeWithHeuristics(context) {
  const files = context.files;
  const riskyFiles = files.filter((file) => /auth|security|payment|billing|token|permission|migration|config|secret/i.test(file.filename));
  const testFiles = files.filter((file) => /test|spec|__tests__|fixtures/i.test(file.filename));
  const totalChanges = files.reduce((total, file) => total + file.changes, 0);
  const findings = [];

  for (const file of riskyFiles.slice(0, 2)) {
    const evidence = file.changedLines.find((line) => /token|auth|secret|permission|invoice|payment|config/i.test(line.content)) ?? file.changedLines[0];
    findings.push({
      severity: "high",
      type: "Risk",
      file: file.filename,
      line: evidence?.line ?? null,
      title: "High-impact code path changed",
      body: "This PR changes a sensitive area such as auth, permissions, billing, tokens, secrets, migrations, or configuration.",
      evidence: evidence?.content ?? "Filename-level risk signal",
      suggestion: "Ask the author to document the intended invariant and add negative-path tests for this behavior.",
    });
  }

  if (testFiles.length === 0 && files.some((file) => !/\.(md|txt)$/i.test(file.filename))) {
    findings.push({
      severity: "medium",
      type: "Tests",
      file: "PR test coverage",
      line: null,
      title: "No changed test files detected",
      body: "The PR changes non-documentation files without visible test updates.",
      evidence: "No filenames matched test/spec/__tests__/fixtures.",
      suggestion: "Request targeted tests for the main success path and at least one failure path.",
    });
  }

  if (totalChanges > 500) {
    findings.push({
      severity: "medium",
      type: "Reviewability",
      file: "Large diff",
      line: null,
      title: "Large PR may hide unrelated changes",
      body: `The PR contains ${totalChanges} changed lines across ${files.length} files, increasing review complexity.`,
      evidence: `${context.pr.changedFiles} files changed, +${context.pr.additions}/-${context.pr.deletions}.`,
      suggestion: "Split mechanical refactors from behavior changes or provide a guided review checklist.",
    });
  }

  if (findings.length === 0) {
    const firstChanged = files.find((file) => file.changedLines.length);
    findings.push({
      severity: "low",
      type: "Review",
      file: firstChanged?.filename ?? "PR",
      line: firstChanged?.changedLines[0]?.line ?? null,
      title: "No major heuristic risks detected",
      body: "Metadata and diff heuristics did not find obvious high-risk patterns.",
      evidence: firstChanged?.changedLines[0]?.content ?? "No patch evidence available from GitHub.",
      suggestion: "Proceed with normal human review and verify the main behavior manually.",
    });
  }

  return {
    score: scoreFindings(findings),
    files: files.length,
    confidence: files.some((file) => file.patch) ? "Medium" : "Low",
    summary: buildSummary(context, testFiles, riskyFiles, totalChanges),
    findings,
    reviewComment: "",
  };
}

function buildSummary(context, testFiles, riskyFiles, totalChanges) {
  return [
    {
      title: context.pr.title,
      body: context.pr.body ? context.pr.body.slice(0, 260) : "No PR description was provided.",
    },
    {
      title: "Diff footprint",
      body: `${context.files.length} changed files, ${totalChanges} changed lines, ${testFiles.length} test-related files.`,
    },
    {
      title: "Line-level context",
      body: `${context.files.reduce((total, file) => total + file.changedLines.length, 0)} added lines extracted from GitHub patches for review grounding.`,
    },
    {
      title: "High-risk paths",
      body: riskyFiles.length ? riskyFiles.map((file) => file.filename).slice(0, 4).join(", ") : "No obvious high-risk filenames detected.",
    },
  ];
}

async function analyzeWithOpenAI(context) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: controller.signal,
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: openaiModel,
      input: [
        {
          role: "system",
          content:
            "You are PatchPilot, an expert code reviewer. Review GitHub PR diffs. Only report issues supported by file and line evidence. Prefer correctness, security, reliability, tests, and maintainability findings over style comments.",
        },
        {
          role: "user",
          content: `Review this PR context and return JSON matching the schema. Keep findings actionable and avoid duplicates.\n\n${JSON.stringify(trimContextForModel(context), null, 2)}`,
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "patchpilot_review",
          strict: true,
          schema: reviewSchema(),
        },
      },
    }),
  });
  clearTimeout(timeout);

  if (!response.ok) {
    throw new Error(`OpenAI API failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  const outputText =
    data.output_text ??
    data.output?.flatMap((item) => item.content ?? []).find((item) => item.type === "output_text")?.text;
  if (!outputText) {
    throw new Error("OpenAI response did not contain output text");
  }
  return JSON.parse(outputText);
}

function trimContextForModel(context) {
  return {
    ...context,
    files: context.files.slice(0, 25).map((file) => ({
      ...file,
      patch: file.patch.slice(0, 5000),
      changedLines: file.changedLines.slice(0, 80),
    })),
  };
}

function reviewSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["score", "confidence", "summary", "findings", "reviewComment"],
    properties: {
      score: { type: "number", minimum: 0, maximum: 100 },
      confidence: { type: "string", enum: ["Low", "Medium", "High"] },
      summary: {
        type: "array",
        minItems: 3,
        maxItems: 5,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["title", "body"],
          properties: {
            title: { type: "string" },
            body: { type: "string" },
          },
        },
      },
      findings: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["severity", "type", "file", "line", "title", "body", "evidence", "suggestion"],
          properties: {
            severity: { type: "string", enum: ["high", "medium", "low"] },
            type: { type: "string" },
            file: { type: "string" },
            line: { type: ["number", "null"] },
            title: { type: "string" },
            body: { type: "string" },
            evidence: { type: "string" },
            suggestion: { type: "string" },
          },
        },
      },
      reviewComment: { type: "string" },
    },
  };
}

function normalizeReview(aiReview, fallbackReview) {
  const review = {
    ...fallbackReview,
    ...aiReview,
    files: fallbackReview.files,
    findings: Array.isArray(aiReview.findings) && aiReview.findings.length ? aiReview.findings : fallbackReview.findings,
    summary: Array.isArray(aiReview.summary) && aiReview.summary.length ? aiReview.summary : fallbackReview.summary,
  };
  review.score = Number.isFinite(review.score) ? review.score : scoreFindings(review.findings);
  return review;
}

function scoreFindings(findings) {
  const base = findings.reduce((total, finding) => {
    return total + ({ high: 32, medium: 18, low: 8 }[finding.severity] ?? 10);
  }, 0);
  return Math.max(12, Math.min(98, base));
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}
