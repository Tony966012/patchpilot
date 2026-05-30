const sampleReview = {
  score: 72,
  files: 8,
  confidence: "High",
  source: "sample",
  model: "Built-in sample",
  summary: [
    {
      title: "Auth middleware changed",
      body: "PR introduces a new token refresh branch and changes request rejection behavior for expired sessions.",
    },
    {
      title: "Billing worker retry logic updated",
      body: "The worker now retries failed invoice syncs with exponential backoff, but shares the same idempotency key across attempts.",
    },
    {
      title: "Frontend settings page refactor",
      body: "Account settings now calls the new profile endpoint and removes a legacy client-side validation path.",
    },
    {
      title: "Tests added selectively",
      body: "Unit tests cover successful refresh and retry scheduling, while timeout and permission-denied cases remain uncovered.",
    },
  ],
  findings: [
    {
      severity: "high",
      type: "Correctness",
      file: "src/server/auth/session.ts",
      line: 84,
      title: "Expired refresh token can still create an authenticated session",
      body: "The new branch checks token presence before expiry validation. A request with an expired refresh token can pass into createSession when accessToken is absent.",
      evidence: "if (refreshToken) return createSession(refreshToken)",
      suggestion: "Move the expiry check before the presence check and add a regression test for expired refresh tokens.",
    },
    {
      severity: "medium",
      type: "Reliability",
      file: "src/workers/billingRetry.ts",
      line: 51,
      title: "Retry loop may duplicate downstream invoice writes",
      body: "All retry attempts reuse the first attempt payload but do not persist the external provider response. A timeout after provider success can replay the write.",
      evidence: "await provider.createInvoice(payload)",
      suggestion: "Persist provider operation ids and short-circuit retries when the provider has already accepted the invoice.",
    },
    {
      severity: "medium",
      type: "Tests",
      file: "tests/auth/session.test.ts",
      line: null,
      title: "Permission-denied path has no coverage",
      body: "The changed middleware now maps permission errors to 401 instead of 403, but no test locks the intended behavior.",
      evidence: "No regression test covers the permission-denied branch.",
      suggestion: "Add tests for expired, permission-denied, and malformed-token cases before merging.",
    },
    {
      severity: "low",
      type: "Maintainability",
      file: "web/settings/ProfileForm.tsx",
      line: 132,
      title: "Validation responsibility is split across two layers",
      body: "Client and server validation messages now drift in wording, which can confuse users and future maintainers.",
      evidence: "setError(serverError.message)",
      suggestion: "Consider sharing a validation schema or mapping server errors into stable UI messages.",
    },
  ],
};

const state = {
  mode: "balanced",
  review: structuredClone(sampleReview),
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function setStatus(text, busy = false) {
  const status = $("#runStatus");
  status.lastChild.textContent = ` ${text}`;
  status.querySelector("span").style.background = busy ? "#f0b35a" : "#59c3a5";
}

function severityWeight(severity) {
  return { high: 32, medium: 18, low: 8 }[severity] ?? 10;
}

function scoreReview(review) {
  const base =
    Number.isFinite(review.score) && review.score > 0
      ? review.score
      : review.findings.reduce((total, item) => total + severityWeight(item.severity), 0);
  const modeDelta = { strict: 8, balanced: 0, fast: -6 }[state.mode];
  return Math.max(12, Math.min(98, base + modeDelta));
}

function renderReview() {
  const review = state.review;
  const score = scoreReview(review);

  $("#riskScore").textContent = score;
  $("#fileCount").textContent = review.files;
  $("#findingCount").textContent = review.findings.length;
  $("#confidence").textContent = review.confidence;
  setStatus(`${review.source ?? "Local"} · ${review.model ?? "Review ready"}`);

  $("#summaryGrid").innerHTML = review.summary
    .map(
      (item) => `
        <section class="summary-card">
          <h3>${escapeHtml(item.title)}</h3>
          <p>${escapeHtml(item.body)}</p>
        </section>
      `,
    )
    .join("");

  $("#findingsList").innerHTML = review.findings
    .map(
      (item) => `
        <section class="finding-card">
          <div class="finding-meta">
            <span class="tag ${item.severity}">${item.severity.toUpperCase()}</span>
            <span class="tag">${escapeHtml(item.type)}</span>
            <span class="tag">${escapeHtml(formatLocation(item))}</span>
          </div>
          <h3>${escapeHtml(item.title)}</h3>
          <p>${escapeHtml(item.body)}</p>
          <p><strong>Evidence:</strong> ${escapeHtml(item.evidence ?? "No evidence snippet provided.")}</p>
          <p><strong>Suggested fix:</strong> ${escapeHtml(item.suggestion)}</p>
        </section>
      `,
    )
    .join("");

  $("#reviewComment").value = generateComment(review, score);
}

function generateComment(review, score) {
  const topFindings = review.findings
    .slice(0, 3)
    .map(
      (item, index) =>
        `${index + 1}. [${item.severity.toUpperCase()}] ${formatLocation(item)} - ${item.title}\n   Evidence: ${item.evidence ?? "No evidence snippet provided."}\n   ${item.suggestion}`,
    )
    .join("\n\n");

  if (review.reviewComment) {
    return review.reviewComment;
  }

  return `AI Review Summary

Risk score: ${score}/100
Confidence: ${review.confidence}
Source: ${review.source ?? "local"} (${review.model ?? "not configured"})

What changed:
${review.summary.map((item) => `- ${item.title}: ${item.body}`).join("\n")}

Recommended review focus:
${topFindings}

Merge recommendation:
${score >= 70 ? "Request changes before merge. The PR has at least one correctness or reliability risk with clear line-level evidence." : "Approve after the author addresses the listed suggestions or explains the tradeoff."}

Model and context notes:
- Fast triage model ranks files by risk and diff size.
- Deep model reviews high-risk chunks with nearby symbols and test context.
- Findings are posted only when they include severity, evidence, and a concrete fix suggestion.`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    }[char];
  });
}

function formatLocation(item) {
  return item.line ? `${item.file}:${item.line}` : item.file;
}

function parsePrUrl(url) {
  const match = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!match) return null;
  return { owner: match[1], repo: match[2], pull: match[3] };
}

async function fetchPublicPr(url) {
  const parsed = parsePrUrl(url);
  if (!parsed) {
    throw new Error("Please enter a GitHub PR URL in the format https://github.com/owner/repo/pull/123");
  }

  const apiBase = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/pulls/${parsed.pull}`;
  const [prResponse, filesResponse] = await Promise.all([fetch(apiBase), fetch(`${apiBase}/files`)]);
  if (!prResponse.ok || !filesResponse.ok) {
    throw new Error("GitHub API did not return this PR. The demo will use sample data instead.");
  }

  const pr = await prResponse.json();
  const files = await filesResponse.json();
  return analyzeGithubPr(pr, files);
}

async function fetchBackendReview(url) {
  const response = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prUrl: url,
      mode: state.mode,
      modelStrategy: $("#modelSelect").value,
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? `Backend returned ${response.status}`);
  }
  return response.json();
}

function analyzeGithubPr(pr, files) {
  const riskyFiles = files.filter((file) => /auth|security|payment|billing|token|permission|migration|config/i.test(file.filename));
  const testFiles = files.filter((file) => /test|spec|__tests__/i.test(file.filename));
  const totalChanges = files.reduce((total, file) => total + file.changes, 0);

  const findings = [];
  if (riskyFiles.length) {
    findings.push({
      severity: "high",
      type: "Risk",
      file: riskyFiles[0].filename,
      title: "High-impact area changed",
      body: "This PR touches authentication, billing, permissions, migrations, or configuration code. These areas need line-level human review even when tests pass.",
      suggestion: "Ask the author to identify the intended invariant and verify negative-path tests for this file.",
    });
  }
  if (testFiles.length === 0) {
    findings.push({
      severity: "medium",
      type: "Tests",
      file: "PR test coverage",
      title: "No changed test files detected",
      body: "The PR changes production code without adding or updating visible test files.",
      suggestion: "Request targeted tests for the main behavior change and at least one failure path.",
    });
  }
  if (totalChanges > 500) {
    findings.push({
      severity: "medium",
      type: "Reviewability",
      file: "Large diff",
      title: "Large PR may hide unrelated changes",
      body: `The PR contains ${totalChanges} changed lines across ${files.length} files, which raises review complexity.`,
      suggestion: "Split mechanical refactors from behavior changes, or ask for a guided review checklist.",
    });
  }
  if (findings.length === 0) {
    findings.push({
      severity: "low",
      type: "Review",
      file: files[0]?.filename ?? "PR",
      title: "No major heuristic risks detected",
      body: "The PR looks reviewable from metadata and filename-level analysis.",
      suggestion: "Proceed with normal code review and verify business behavior manually.",
    });
  }

  return {
    score: 0,
    files: files.length,
    confidence: files.some((file) => file.patch) ? "Medium" : "Low",
    summary: [
      {
        title: pr.title,
        body: pr.body ? pr.body.slice(0, 220) : "No PR description was provided.",
      },
      {
        title: "Diff footprint",
        body: `${files.length} changed files, ${totalChanges} changed lines, ${testFiles.length} test-related files.`,
      },
      {
        title: "High-risk paths",
        body: riskyFiles.length ? riskyFiles.map((file) => file.filename).slice(0, 4).join(", ") : "No obvious high-risk filenames detected.",
      },
      {
        title: "Reviewer next step",
        body: "Use generated findings as a triage layer, then inspect the exact diff before posting comments.",
      },
    ],
    findings,
  };
}

async function analyzeCurrentUrl() {
  const url = $("#prUrl").value.trim();
  setStatus("Analyzing", true);
  try {
    state.review = await fetchBackendReview(url);
  } catch (error) {
    console.info("Backend review unavailable:", error.message);
    try {
      state.review = await fetchPublicPr(url);
      state.review.source = "browser-github-heuristic";
      state.review.model = "Frontend fallback";
    } catch (fallbackError) {
      state.review = structuredClone(sampleReview);
      console.info("Sample fallback loaded:", fallbackError.message);
    }
  }
  renderReview();
}

function copyText(text) {
  navigator.clipboard?.writeText(text);
  setStatus("Copied");
}

$$(".tabs button").forEach((button) => {
  button.addEventListener("click", () => {
    $$(".tabs button").forEach((item) => item.classList.remove("active"));
    $$(".tab-page").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    $(`#${button.dataset.tab}`).classList.add("active");
  });
});

$$(".segmented button").forEach((button) => {
  button.addEventListener("click", () => {
    $$(".segmented button").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    state.mode = button.dataset.mode;
    renderReview();
  });
});

$("#loadBtn").addEventListener("click", analyzeCurrentUrl);
$("#sampleBtn").addEventListener("click", () => {
  state.review = structuredClone(sampleReview);
  setStatus("Sample loaded");
  renderReview();
});
$("#copyFindings").addEventListener("click", () => {
  const text = state.review.findings
    .map(
      (item) =>
        `[${item.severity.toUpperCase()}] ${formatLocation(item)}: ${item.title}\n${item.body}\nEvidence: ${item.evidence ?? "No evidence snippet provided."}\nFix: ${item.suggestion}`,
    )
    .join("\n\n");
  copyText(text);
});
$("#copyComment").addEventListener("click", () => copyText($("#reviewComment").value));

renderReview();
