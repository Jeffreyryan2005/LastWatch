import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ShiftEvent, ShiftState, WorkItem } from "../types.js";

export interface GeneratedReportPaths {
  readonly markdownPath: string;
  readonly htmlPath: string;
  readonly webhookJsonPath: string;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(iso));
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function categorize(items: WorkItem[]): {
  fixed: WorkItem[];
  reverted: WorkItem[];
  escalated: WorkItem[];
  quarantined: WorkItem[];
  skipped: WorkItem[];
} {
  return {
    fixed: items.filter((i) => i.status === "pr_opened" || i.status === "fixed_local"),
    reverted: items.filter((i) => i.status === "reverted"),
    escalated: items.filter((i) => i.status === "escalated"),
    quarantined: items.filter((i) => i.status === "quarantined"),
    skipped: items.filter((i) => i.status === "skipped")
  };
}

function shiftHeadline(state: ShiftState): string {
  const groups = categorize(state.items);
  const durationMs = Date.parse(state.finishedAt ?? state.updatedAt) - Date.parse(state.startedAt);
  const duration = formatDuration(durationMs);
  const crashedNote =
    state.crashesRecovered.length > 0
      ? ` Survived ${state.crashesRecovered.length} crash(es) and picked up where it left off.`
      : "";

  if (groups.fixed.length === 0 && groups.reverted.length === 0 && groups.escalated.length === 0) {
    return `Quiet ${duration} shift. Nothing broke, nothing needed a patch, and nothing was invented to look busy.${crashedNote}`;
  }
  if (groups.reverted.length > 0 || groups.escalated.length > 0) {
    return `${duration} shift complete: ${groups.fixed.length} clean fix(es) ready, ${groups.reverted.length} self-reverted, ${groups.escalated.length + groups.quarantined.length} left for a human.${crashedNote}`;
  }
  return `${duration} shift complete: ${groups.fixed.length} verified fix(es) cleared tests and SonarQube.${crashedNote}`;
}

export function renderMarkdownReport(
  state: ShiftState,
  events: ShiftEvent[],
  timeZone = "Asia/Kolkata"
): string {
  const groups = categorize(state.items);
  const durationMs = Date.parse(state.finishedAt ?? state.updatedAt) - Date.parse(state.startedAt);
  const lines: string[] = [
    `# LastWatch Morning Handover — \`${state.shiftId}\``,
    "",
    `> ${shiftHeadline(state)}`,
    "",
    `- **Window:** ${formatTime(state.startedAt, timeZone)} → ${formatTime(state.finishedAt ?? state.updatedAt, timeZone)} (${timeZone})`,
    `- **Duration:** ${formatDuration(durationMs)} across ${state.completedCycles} cycle(s)`,
    `- **Target:** \`${state.targetRepo}\` (\`${state.baseBranch}\`)`,
    `- **Tirion invocations:** ${state.totalTirionCalls} (${state.totalTokensUsed.toLocaleString()} tokens)`,
    `- **Crash recoveries:** ${state.crashesRecovered.length}`,
    ""
  ];

  if (state.baselineGate || state.latestGate) {
    lines.push("## SonarQube Quality Gate Delta", "");
    lines.push("| Metric | Baseline | Latest |");
    lines.push("|---|---:|---:|");
    lines.push(`| Gate status | \`${state.baselineGate?.status ?? "N/A"}\` | \`${state.latestGate?.status ?? "N/A"}\` |`);
    lines.push(`| Open issues | ${state.baselineGate?.openIssues ?? "—"} | ${state.latestGate?.openIssues ?? "—"} |`);
    lines.push(`| Bugs | ${state.baselineGate?.bugs ?? "—"} | ${state.latestGate?.bugs ?? "—"} |`);
    lines.push(`| Vulnerabilities | ${state.baselineGate?.vulnerabilities ?? "—"} | ${state.latestGate?.vulnerabilities ?? "—"} |`);
    lines.push(`| Code smells | ${state.baselineGate?.codeSmells ?? "—"} | ${state.latestGate?.codeSmells ?? "—"} |`);
    lines.push("");
  }

  lines.push("## Verified Fixes", "");
  if (groups.fixed.length === 0) {
    lines.push("None landed overnight.", "");
  } else {
    for (const item of groups.fixed) {
      const ref = item.prUrl ? `[PR](${item.prUrl})` : item.branchName ? `branch \`${item.branchName}\`` : "local";
      lines.push(`- **${item.title}** (\`${item.id}\`, ${ref})`);
      lines.push(`  - ${item.evidence.summary}`);
      if (item.finalReason) lines.push(`  - Verdict: ${item.finalReason}`);
    }
    lines.push("");
  }

  lines.push("## What Went Wrong / Refused to Touch", "");
  const problems = [...groups.reverted, ...groups.escalated, ...groups.quarantined, ...groups.skipped];
  if (problems.length === 0) {
    lines.push("Nothing reverted or escalated.", "");
  } else {
    for (const item of problems) {
      lines.push(`- **\`${item.status.toUpperCase()}\` — ${item.title}** (\`${item.id}\`)`);
      lines.push(`  - Why: ${item.finalReason ?? item.evidence.summary}`);
      const lastAttempt = item.attempts.at(-1);
      if (lastAttempt?.policyViolations.length) {
        lines.push(`  - Policy blocks: ${lastAttempt.policyViolations.join("; ")}`);
      }
    }
    lines.push("");
  }

  if (state.crashesRecovered.length > 0) {
    lines.push("## Crash Recovery Log", "");
    for (const crash of state.crashesRecovered) {
      lines.push(
        `- ${formatTime(crash.detectedAt, timeZone)}: resumed from \`${crash.resumedFromStep}\` (${crash.skippedCompletedCount} completed step(s) skipped, zero duplicate work).`
      );
    }
    lines.push("");
  }

  lines.push(`_Source log: \`runs/${state.shiftId}/events.jsonl\` (${events.length} events recorded)._`, "");
  return lines.join("\n");
}

function renderItemRows(items: WorkItem[], emptyText: string, tone: "ok" | "warn" | "bad"): string {
  if (items.length === 0) {
    return `<p class="empty">${escapeHtml(emptyText)}</p>`;
  }
  return items
    .map((item) => {
      const lastAttempt = item.attempts.at(-1);
      const meta = [
        item.id,
        item.kind,
        item.severity,
        lastAttempt ? `${lastAttempt.testPassCount}/${lastAttempt.testRunCount} tests` : undefined,
        lastAttempt?.tirionSessionId ? `session ${lastAttempt.tirionSessionId.slice(0, 8)}` : undefined
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · ");
      const link = item.prUrl
        ? `<a href="${escapeHtml(item.prUrl)}">open PR</a>`
        : item.branchName
          ? `<code>${escapeHtml(item.branchName)}</code>`
          : "";
      const diffBlock = lastAttempt?.diffPreview
        ? `<details class="diff-box"><summary>Inspect patch diff (${lastAttempt.diffLines} line(s))</summary><pre><code>${escapeHtml(lastAttempt.diffPreview)}</code></pre></details>`
        : "";
      return `
        <article class="row row-${tone}">
          <div class="row-head">
            <span class="badge badge-${tone}">${escapeHtml(item.status.replaceAll("_", " "))}</span>
            <strong>${escapeHtml(item.title)}</strong>
            <span class="row-link">${link}</span>
          </div>
          <p class="row-detail">${escapeHtml(item.finalReason ?? item.evidence.summary)}</p>
          <p class="row-meta">${escapeHtml(meta)}</p>
          ${diffBlock}
        </article>`;
    })
    .join("\n");
}

export function renderHtmlReport(
  state: ShiftState,
  events: ShiftEvent[],
  timeZone = "Asia/Kolkata"
): string {
  const groups = categorize(state.items);
  const durationMs = Date.parse(state.finishedAt ?? state.updatedAt) - Date.parse(state.startedAt);
  const needsHuman = [...groups.reverted, ...groups.escalated, ...groups.quarantined];
  const recentEvents = events.slice(-24);
  const gateText = state.latestGate?.status ?? state.baselineGate?.status ?? "UNCONFIGURED";
  const issueDelta =
    state.baselineGate && state.latestGate
      ? `${state.baselineGate.openIssues} → ${state.latestGate.openIssues}`
      : "—";

  const timelineRows = recentEvents
    .map(
      (event) => `
      <tr>
        <td class="mono">${escapeHtml(formatTime(event.ts, timeZone))}</td>
        <td class="mono agent">${escapeHtml(event.agent)}</td>
        <td class="mono">${escapeHtml(event.kind)}</td>
        <td>${escapeHtml(event.message)}</td>
      </tr>`
    )
    .join("\n");

  const gateConditions = state.latestGate?.conditions ?? state.baselineGate?.conditions ?? [];
  const gateSection =
    gateConditions.length > 0
      ? `<h2>SonarQube Quality Gate Conditions</h2>
    <table>
      <thead>
        <tr><th>Metric</th><th>Actual</th><th>Threshold</th><th>Status</th></tr>
      </thead>
      <tbody>
        ${gateConditions
          .map(
            (c) => `<tr>
          <td class="mono">${escapeHtml(c.metricKey)}</td>
          <td class="mono">${escapeHtml(c.actualValue ?? "—")}</td>
          <td class="mono">${escapeHtml(c.errorThreshold ?? "—")}</td>
          <td class="mono">${escapeHtml(c.status)}</td>
        </tr>`
          )
          .join("\n")}
      </tbody>
    </table>`
      : "";

  const crashBanner =
    state.crashesRecovered.length > 0
      ? `<section class="callout">
          <strong>Pull-the-plug recovery verified:</strong>
          ${state.crashesRecovered.length} interruption(s) survived. Latest resumed from
          <code>${escapeHtml(state.crashesRecovered.at(-1)?.resumedFromStep ?? "checkpoint")}</code>
          without redoing completed work.
        </section>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LastWatch Handover — ${escapeHtml(state.shiftId)}</title>
  <style>
    :root {
      --bg: #f6f5f2;
      --surface: #ffffff;
      --ink: #18181b;
      --muted: #52525b;
      --line: #dedbd4;
      --ok: #0f766e;
      --warn: #b45309;
      --bad: #b91c1c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 40px 20px 64px;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
      line-height: 1.5;
    }
    main { max-width: 880px; margin: 0 auto; }
    header { border-bottom: 2px solid var(--ink); padding-bottom: 18px; margin-bottom: 24px; }
    .eyebrow {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
      margin: 0 0 6px;
    }
    h1 { font-size: 28px; margin: 0 0 8px; letter-spacing: -0.02em; }
    .lead { margin: 0; color: var(--muted); font-size: 15px; }
    .metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 1px;
      background: var(--line);
      border: 1px solid var(--line);
      margin-bottom: 24px;
    }
    .metric { background: var(--surface); padding: 14px 16px; }
    .metric-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
    .metric-value { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 22px; font-weight: 600; margin-top: 4px; }
    .callout {
      border-left: 3px solid var(--ok);
      background: var(--surface);
      padding: 12px 16px;
      margin-bottom: 24px;
      font-size: 14px;
      border-top: 1px solid var(--line);
      border-right: 1px solid var(--line);
      border-bottom: 1px solid var(--line);
    }
    h2 {
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin: 28px 0 10px;
      color: var(--muted);
    }
    .row {
      background: var(--surface);
      border: 1px solid var(--line);
      border-left-width: 3px;
      padding: 12px 16px;
      margin-bottom: 8px;
    }
    .row-ok { border-left-color: var(--ok); }
    .row-warn { border-left-color: var(--warn); }
    .row-bad { border-left-color: var(--bad); }
    .row-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
    .row-link { margin-left: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
    .row-link a { color: var(--ok); }
    .badge {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      text-transform: uppercase;
      padding: 1px 6px;
      border: 1px solid var(--line);
    }
    .badge-ok { color: var(--ok); }
    .badge-warn { color: var(--warn); }
    .badge-bad { color: var(--bad); }
    .row-detail { margin: 6px 0 4px; font-size: 14px; }
    .row-meta { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--muted); }
    .empty { background: var(--surface); border: 1px dashed var(--line); padding: 12px 16px; color: var(--muted); font-size: 14px; margin: 0; }
    table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--line); font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); background: #fbfaf8; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; white-space: nowrap; }
    .agent { color: var(--muted); }
    .diff-box { margin-top: 8px; }
    .diff-box summary { cursor: pointer; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--muted); }
    .diff-box pre { margin: 8px 0 0; padding: 10px 12px; background: #fbfaf8; border: 1px solid var(--line); overflow-x: auto; font-size: 12px; line-height: 1.45; }
    footer { margin-top: 28px; font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">LastWatch Morning Handover · ${escapeHtml(state.shiftId)} · ${escapeHtml(formatDuration(durationMs))}</p>
      <h1>${escapeHtml(state.targetRepo)} (${escapeHtml(state.baseBranch)})</h1>
      <p class="lead">${escapeHtml(shiftHeadline(state))}</p>
    </header>

    <section class="metrics">
      <div class="metric">
        <div class="metric-label">Verified Fixes</div>
        <div class="metric-value">${groups.fixed.length}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Self-Reverted</div>
        <div class="metric-value">${groups.reverted.length}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Needs Human</div>
        <div class="metric-value">${groups.escalated.length + groups.quarantined.length}</div>
      </div>
      <div class="metric">
        <div class="metric-label">SonarQube Gate</div>
        <div class="metric-value">${escapeHtml(gateText)} (${escapeHtml(issueDelta)})</div>
      </div>
    </section>

    ${crashBanner}

    <h2>What Went Wrong / Refused to Touch</h2>
    ${renderItemRows(needsHuman, "No fixes reverted, quarantined, or escalated during this shift.", "bad")}

    <h2>Verified Fixes Ready for Review</h2>
    ${renderItemRows(groups.fixed, "No code changes cleared verification overnight.", "ok")}

    <h2>Skipped by Policy / Memory</h2>
    ${renderItemRows(groups.skipped, "Nothing skipped.", "warn")}

    ${gateSection}

    <h2>Shift Log (Last ${recentEvents.length} of ${events.length} Events)</h2>
    <table>
      <thead>
        <tr><th>Time</th><th>Agent</th><th>Event</th><th>Detail</th></tr>
      </thead>
      <tbody>${timelineRows}</tbody>
    </table>

    <footer>
      Generated at ${escapeHtml(formatTime(new Date().toISOString(), timeZone))} (${escapeHtml(timeZone)}) ·
      Tirion calls: ${state.totalTirionCalls} · Tokens: ${state.totalTokensUsed.toLocaleString()} ·
      Source: runs/${escapeHtml(state.shiftId)}/events.jsonl
    </footer>
  </main>
</body>
</html>
`;
}

export function buildWebhookPayload(
  state: ShiftState,
  format: "discord" | "slack"
): Record<string, unknown> {
  const groups = categorize(state.items);
  const topFixed = groups.fixed.slice(0, 3).map((item) => {
    const ref = item.prUrl ? ` (${item.prUrl})` : "";
    return `- [ok] ${item.title}${ref}`;
  });
  const topRefused = [...groups.reverted, ...groups.escalated, ...groups.quarantined]
    .slice(0, 3)
    .map((item) => `- [${item.status}] ${item.title} — ${item.finalReason ?? item.evidence.summary}`);

  const lines = [
    `**LastWatch morning handover — \`${state.shiftId}\`**`,
    shiftHeadline(state),
    `Fixed: ${groups.fixed.length} | Reverted: ${groups.reverted.length} | Needs human: ${groups.escalated.length + groups.quarantined.length} | SonarQube: ${state.latestGate?.status ?? "UNCONFIGURED"} | Tirion tokens: ${state.totalTokensUsed.toLocaleString()}`
  ];
  if (topFixed.length > 0) {
    lines.push("", "**Ready to review:**", ...topFixed);
  }
  if (topRefused.length > 0) {
    lines.push("", "**What I refused or broke (honest log):**", ...topRefused);
  }
  const summary = lines.join("\n").slice(0, 1900);

  return format === "discord" ? { content: summary } : { text: summary };
}

export function writeMorningReportArtifacts(
  outputDir: string,
  state: ShiftState,
  events: ShiftEvent[],
  timeZone = "Asia/Kolkata",
  webhookFormat: "discord" | "slack" = "discord"
): GeneratedReportPaths {
  mkdirSync(outputDir, { recursive: true });
  const markdownPath = join(outputDir, "MORNING_REPORT.md");
  const htmlPath = join(outputDir, "morning-report.html");
  const webhookJsonPath = join(outputDir, "webhook-payload.json");

  writeFileSync(markdownPath, renderMarkdownReport(state, events, timeZone), "utf8");
  writeFileSync(htmlPath, renderHtmlReport(state, events, timeZone), "utf8");
  writeFileSync(webhookJsonPath, `${JSON.stringify(buildWebhookPayload(state, webhookFormat), null, 2)}\n`, "utf8");

  return { markdownPath, htmlPath, webhookJsonPath };
}
