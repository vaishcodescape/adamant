#!/usr/bin/env node
/**
 * scripts/heal-timings.mjs
 *
 * Reads a run's wall-clock duration and breakdown from Postgres:
 * - reads runs, audit_events, sandbox_results
 * - prints: total duration, attempts count, per-stage durations, sandbox durations, model calls and usage
 * - accepts --run <id> or defaults to the latest run
 */

import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Format milliseconds into human-readable duration (e.g. 1m 23s or 450 ms).
 */
export function formatDuration(ms) {
  if (ms == null || isNaN(ms)) return '0 ms'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} s (${Math.round(ms).toLocaleString('en-US')} ms)`
  // Rounded once, so 119.5 s reads 2m 0s rather than 1m 60s.
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const remainingSeconds = total % 60
  return `${minutes}m ${remainingSeconds}s (${Math.round(ms).toLocaleString('en-US')} ms)`
}

/**
 * Pure calculation function to compute timings breakdown from database records.
 *
 * @param {{
 *   run: Record<string, any>,
 *   auditEvents: Array<Record<string, any>>,
 *   sandboxResults: Array<Record<string, any>>
 * }} data
 */
export function computeBreakdown({ run, auditEvents = [], sandboxResults = [] }) {
  if (!run) {
    throw new Error('Run record is required')
  }

  // Calculate total run wall-clock duration
  const createdAt = run.created_at ? new Date(run.created_at).getTime() : null
  const completedAt = run.completed_at
    ? new Date(run.completed_at).getTime()
    : run.updated_at
      ? new Date(run.updated_at).getTime()
      : null

  let totalDurationMs = 0
  if (createdAt && completedAt) {
    totalDurationMs = Math.max(0, completedAt - createdAt)
  } else if (createdAt && auditEvents.length > 0) {
    const lastEventTime = Math.max(
      ...auditEvents.map((e) => new Date(e.created_at).getTime()).filter((t) => !isNaN(t)),
    )
    if (!isNaN(lastEventTime)) {
      totalDurationMs = Math.max(0, lastEventTime - createdAt)
    }
  }

  // Per-stage durations from audit_events
  const stages = {}
  let modelCallCount = 0
  let modelDurationMs = 0
  const modelUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
  }

  for (const event of auditEvents) {
    const eventType = event.event_type || ''
    const payload = event.payload || {}

    // Check for explicit stage
    let stageName = payload.stage
    if (!stageName && eventType.startsWith('stage.')) {
      stageName = eventType.slice(6)
    } else if (!stageName && eventType.startsWith('run.')) {
      // Common events mapped to stages
      if (eventType === 'run.retrieved') stageName = 'retrieve'
      else if (eventType === 'run.diagnosed') stageName = 'diagnose'
      else if (eventType === 'run.planned') stageName = 'plan'
      else if (eventType === 'run.patched') stageName = 'patch'
      else if (eventType === 'run.sandboxed') stageName = 'sandbox'
      else if (eventType === 'run.pr_opened' || eventType === 'run.merged') stageName = 'publish'
    } else if (!stageName && (eventType === 'agent.run' || eventType === 'model.call')) {
      stageName = eventType
    }

    if (stageName) {
      if (!stages[stageName]) {
        stages[stageName] = { durationMs: 0, count: 0 }
      }
      stages[stageName].count += 1
      if (typeof payload.durationMs === 'number') {
        stages[stageName].durationMs += payload.durationMs
      }
    }

    // Model telemetry
    if (eventType === 'model.call') {
      modelCallCount += 1
      if (typeof payload.durationMs === 'number') {
        modelDurationMs += payload.durationMs
      }
      if (payload.usage) {
        modelUsage.inputTokens += payload.usage.input || payload.usage.prompt_tokens || 0
        modelUsage.outputTokens += payload.usage.output || payload.usage.completion_tokens || 0
        modelUsage.cachedTokens += payload.usage.cached || 0
        modelUsage.reasoningTokens += payload.usage.reasoning || 0
      }
    } else if (eventType === 'agent.run') {
      const requests = typeof payload.requests === 'number' ? payload.requests : 1
      modelCallCount += requests
      if (typeof payload.durationMs === 'number') {
        modelDurationMs += payload.durationMs
      }
      if (payload.usage) {
        modelUsage.inputTokens += payload.usage.input || payload.usage.prompt_tokens || 0
        modelUsage.outputTokens += payload.usage.output || payload.usage.completion_tokens || 0
        modelUsage.cachedTokens += payload.usage.cached || 0
        modelUsage.reasoningTokens += payload.usage.reasoning || 0
      }
    }
  }

  // Sandbox calculations
  const sandboxAttempts = []
  let totalSandboxDurationMs = 0

  for (const sb of sandboxResults) {
    const started = sb.started_at ? new Date(sb.started_at).getTime() : null
    const finished = sb.finished_at ? new Date(sb.finished_at).getTime() : null
    const durationMs = started && finished ? Math.max(0, finished - started) : (sb.duration_ms ?? 0)

    totalSandboxDurationMs += durationMs
    sandboxAttempts.push({
      attemptNumber: sb.attempt_number,
      candidateHash: sb.candidate_hash,
      verdict: sb.verdict,
      exitCode: sb.exit_code,
      durationMs,
      commands: sb.commands || [],
    })
  }

  // Determine total attempt count
  const attemptsCount = Math.max(
    sandboxAttempts.filter((a) => a.attemptNumber > 0).length,
    ...sandboxAttempts.map((a) => a.attemptNumber || 0),
    0,
  )

  return {
    runId: run.id,
    kind: run.kind || 'ci',
    status: run.status,
    totalDurationMs,
    attemptsCount,
    stages,
    sandbox: {
      totalDurationMs: totalSandboxDurationMs,
      attempts: sandboxAttempts,
    },
    model: {
      callCount: modelCallCount,
      durationMs: modelDurationMs,
      usage: modelUsage,
    },
  }
}

/**
 * Format the breakdown into a readable text report.
 */
export function formatReport(breakdown) {
  const lines = []
  lines.push('================================================================================')
  lines.push('                      Adamant Heal Timings Breakdown')
  lines.push('================================================================================')
  lines.push(`Run ID:          ${breakdown.runId}`)
  lines.push(`Kind:            ${breakdown.kind}`)
  lines.push(`Status:          ${breakdown.status}`)
  lines.push(`Total Duration:  ${formatDuration(breakdown.totalDurationMs)}`)
  lines.push(`Attempts:        ${breakdown.attemptsCount}`)
  lines.push('')

  lines.push('--- Stage Breakdown ---')
  const stageEntries = Object.entries(breakdown.stages)
  if (stageEntries.length === 0) {
    lines.push('  No stage audit events recorded')
  } else {
    for (const [stage, data] of stageEntries) {
      lines.push(
        `  ${stage.padEnd(16)}: ${formatDuration(data.durationMs).padEnd(28)} (${data.count} event${data.count === 1 ? '' : 's'})`,
      )
    }
  }
  lines.push('')

  lines.push('--- Sandbox Attempts ---')
  if (breakdown.sandbox.attempts.length === 0) {
    lines.push('  No sandbox results recorded')
  } else {
    for (const att of breakdown.sandbox.attempts) {
      const cmds = Array.isArray(att.commands) ? att.commands.join(' && ') : ''
      const exitText = att.exitCode != null ? `exit ${att.exitCode}` : 'no exit code'
      lines.push(
        `  Attempt ${att.attemptNumber}: ${att.verdict} (${exitText}) in ${formatDuration(att.durationMs)} ${cmds ? `[${cmds}]` : ''}`,
      )
    }
    lines.push(`  Total Sandbox Duration: ${formatDuration(breakdown.sandbox.totalDurationMs)}`)
  }
  lines.push('')

  lines.push('--- Model Telemetry ---')
  lines.push(`  Model Calls:     ${breakdown.model.callCount}`)
  lines.push(`  Model Duration:  ${formatDuration(breakdown.model.durationMs)}`)
  const u = breakdown.model.usage
  lines.push(
    `  Tokens:          input: ${u.inputTokens.toLocaleString('en-US')}, cached: ${u.cachedTokens.toLocaleString('en-US')}, output: ${u.outputTokens.toLocaleString('en-US')}, reasoning: ${u.reasoningTokens.toLocaleString('en-US')}`,
  )
  lines.push('================================================================================')

  return lines.join('\n')
}

/**
 * Load pg Pool with fallback if unhoisted.
 */
async function getPgPool(connectionString) {
  let pg
  try {
    pg = await import('pg')
    if (pg.default) pg = pg.default
  } catch {
    const { createRequire } = await import('node:module')
    const req = createRequire(new URL('../server/', import.meta.url))
    pg = req('pg')
  }
  const { Pool } = pg
  return new Pool({ connectionString })
}

/**
 * CLI Entry Point
 */
async function main() {
  const args = process.argv.slice(2)
  let runId = null

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--run' && args[i + 1]) {
      runId = args[i + 1]
      i++
    } else if (args[i].startsWith('--run=')) {
      runId = args[i].slice(6)
    }
  }

  const databaseUrl = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL
  if (!databaseUrl) {
    console.error('Error: NEON_DATABASE_URL environment variable is required.')
    process.exit(1)
  }

  const pool = await getPgPool(databaseUrl)

  try {
    let run
    if (runId) {
      const res = await pool.query('SELECT * FROM runs WHERE id = $1', [runId])
      run = res.rows[0]
      if (!run) {
        console.error(`Error: Run '${runId}' not found.`)
        process.exit(1)
      }
    } else {
      const res = await pool.query('SELECT * FROM runs ORDER BY created_at DESC LIMIT 1')
      run = res.rows[0]
      if (!run) {
        console.error('Error: No runs found in the database.')
        process.exit(1)
      }
    }

    const [auditRes, sandboxRes] = await Promise.all([
      pool.query('SELECT * FROM audit_events WHERE run_id = $1 ORDER BY created_at ASC', [run.id]),
      pool.query('SELECT * FROM sandbox_results WHERE run_id = $1 ORDER BY attempt_number ASC', [
        run.id,
      ]),
    ])

    const breakdown = computeBreakdown({
      run,
      auditEvents: auditRes.rows,
      sandboxResults: sandboxRes.rows,
    })

    console.log(formatReport(breakdown))
  } finally {
    await pool.end()
  }
}

// Only execute when run directly from the command line
const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() === path.resolve(process.argv[1]).toLowerCase()

if (isMain) {
  main().catch((err) => {
    console.error('Fatal error:', err)
    process.exit(1)
  })
}
