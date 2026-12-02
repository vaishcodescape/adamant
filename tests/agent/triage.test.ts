import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { describeFailure, parseFailure } from '../../server/agent/triage.ts'

const actionsLog = [
  '2024-05-01T10:00:00.1234567Z ##[group]Run pnpm test',
  '2024-05-01T10:00:00.1234567Z pnpm test',
  '2024-05-01T10:00:00.1234567Z ##[endgroup]',
  '2024-05-01T10:00:01.1234567Z ',
  '2024-05-01T10:00:01.1234567Z > adamant@0.1.0 test',
  '2024-05-01T10:00:02.1234567Z not ok 1 - adds two numbers',
  '2024-05-01T10:00:02.1234567Z   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal',
  '2024-05-01T10:00:02.1234567Z       at Object.<anonymous> (src/sum.ts:7:10)',
  '2024-05-01T10:00:03.1234567Z not ok 2 - subtracts two numbers',
].join('\n')

describe('CI failure triage', () => {
  it('pulls the first error, the location and the failing tests out of an Actions log', () => {
    const failure = parseFailure(actionsLog)

    assert.equal(failure.location, 'src/sum.ts:7')
    assert.deepEqual(failure.failingTests, ['adds two numbers', 'subtracts two numbers'])
    assert.match(String(failure.firstError), /AssertionError/)
  })

  it('reads the message under a TAP `error: |-` block, not the block marker', () => {
    // node --test on a CI runner (not a TTY) reports in TAP, with YAML diagnostics.
    const tap = [
      '    not ok 1 - applies valid percentage discounts accurately',
      '      ---',
      "      failureType: 'testCodeFailure'",
      '      error: |-',
      '        Expected values to be strictly equal:',
      '        ',
      '        250 !== 750',
      '        ',
      "      code: 'ERR_ASSERTION'",
      "      name: 'AssertionError'",
    ].map((line) => `2026-11-30T17:18:01.6096926Z ${line}`)

    assert.equal(
      parseFailure(tap.join('\n')).firstError,
      'error: Expected values to be strictly equal: 250 !== 750',
    )
  })

  it('keeps a YAML block marker with no body as the line itself', () => {
    assert.equal(parseFailure('error: |-\ncode: 1').firstError, 'error: |-')
  })

  it('names pytest failures by their node id', () => {
    const failure = parseFailure(
      'FAILED tests/test_sum.py::test_add - AssertionError: assert 3 == 5\nFAILED to start the server',
    )

    assert.deepEqual(failure.failingTests, ['tests/test_sum.py::test_add'])
  })

  it('strips timestamps, ANSI colour and Actions grouping from the excerpt', () => {
    const failure = parseFailure(`[31mError: red text[0m\n${actionsLog}`)

    assert.equal(failure.excerpt.includes('##[group]'), false)
    assert.equal(failure.excerpt.includes('2024-05-01T10:00:00'), false)
    assert.equal(failure.excerpt.includes('['), false)
  })

  it('prefers a repository path over one inside node_modules', () => {
    const failure = parseFailure(
      [
        'Error: boom',
        '    at node_modules/vitest/dist/index.js:100:2',
        '    at src/app.ts:42:8',
      ].join('\n'),
    )

    assert.equal(failure.location, 'src/app.ts:42')
  })

  it('skips an absolute runner path inside node_modules too', () => {
    const failure = parseFailure(
      [
        'Error: boom',
        '    at /home/runner/work/eval/eval/node_modules/vitest/dist/index.js:100:2',
        '    at /home/runner/work/eval/eval/src/app.ts:42:8',
      ].join('\n'),
    )

    assert.equal(failure.location, '/home/runner/work/eval/eval/src/app.ts:42')
  })

  it('reads a tsc diagnostic location', () => {
    const failure = parseFailure('src/app.ts(12,4): error TS2345: Argument of type string')

    assert.equal(failure.location, 'src/app.ts:12')
    assert.match(String(failure.firstError), /TS2345/)
  })

  it('bounds the excerpt so a huge log cannot reach the prompt', () => {
    const huge = `${'filler line\n'.repeat(50_000)}Error: boom at src/app.ts:1`
    const failure = parseFailure(huge, { maxExcerptChars: 500 })

    assert.ok(failure.excerpt.length <= 500)
    assert.match(failure.excerpt, /Error: boom/)
  })

  it('keeps the error line in the excerpt when the lines after it are long', () => {
    const log = [
      'Error: boom',
      ...Array.from({ length: 40 }, (_, index) => `${index} ${'x'.repeat(1_000)}`),
      '    at src/app.ts:1:1',
    ].join('\n')
    const failure = parseFailure(log)

    assert.ok(failure.excerpt.length <= 6_000)
    assert.match(failure.excerpt, /^Error: boom\n/)
    assert.match(failure.excerpt, /\n0 x+\n/, 'the lines after the error fill the budget in order')
    assert.equal(failure.location, 'src/app.ts:1')
  })

  it('does not cut a line mid-way to fit the excerpt budget', () => {
    const log = ['Error: boom', 'second line', 'third line', 'fourth line'].join('\n')
    const failure = parseFailure(log, { maxExcerptChars: 30 })

    assert.deepEqual(failure.excerpt.split('\n'), ['Error: boom', 'second line'])
  })

  it('parses a log with a very long line in bounded time', () => {
    const log = ['Error: boom', `    ${'a'.repeat(200_000)}`, '    at src/app.ts:1:1'].join('\n')
    const started = performance.now()
    const failure = parseFailure(log)

    assert.ok(performance.now() - started < 2_000, 'location matching must not backtrack per char')
    assert.equal(failure.location, 'src/app.ts:1')
    assert.match(
      failure.excerpt,
      /at src\/app\.ts:1:1/,
      'a dump line is cut, not the lines after it',
    )
  })

  it('cuts a one-line dump out of firstError before it reaches the prompt', () => {
    const failure = parseFailure(`Error: ${'x'.repeat(5_000)}\n    at src/app.ts:1:1`)

    assert.ok(String(failure.firstError).length <= 1_000)
    assert.match(String(failure.firstError), /^Error: x+$/)
  })

  it('does not throw on an empty or unrecognised log', () => {
    const empty = parseFailure('')

    assert.equal(empty.firstError, null)
    assert.equal(empty.location, null)
    assert.deepEqual(empty.failingTests, [])
    assert.match(describeFailure(empty), /First error: not identified/)
  })

  it('describes the failure in a stable field order for prompt caching', () => {
    const described = describeFailure(parseFailure(actionsLog))

    assert.match(described, /^First error: /)
    assert.match(described, /\nLocation: src\/sum\.ts:7\n/)
    assert.match(described, /\nFailing tests: adds two numbers, subtracts two numbers\n/)
  })

  it('redacts a secret-shaped value out of the excerpt and firstError before either reaches the prompt', () => {
    const leaky = [
      'Error: request to https://x-access-token:ghp_abcdefghijklmnopqrstuvwxyz1234@github.com failed',
      '    at src/client.ts:9:3',
    ].join('\n')

    const failure = parseFailure(leaky)

    assert.equal(failure.excerpt.includes('ghp_abcdefghijklmnopqrstuvwxyz1234'), false)
    assert.equal(String(failure.firstError).includes('ghp_abcdefghijklmnopqrstuvwxyz1234'), false)
    assert.match(failure.excerpt, /\[redacted\]/)
    assert.match(String(failure.firstError), /\[redacted\]/)
    // Redaction must not eat the location the model needs to find the fix.
    assert.equal(failure.location, 'src/client.ts:9')
  })

  it('redacts all of an API key that contains underscores, not just its head', () => {
    const tail = 'Qr7_xYz-0123456789_abcdEFGH'
    const leaky = [
      `Error: OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOp_${tail} was rejected`,
      'Error: ANTHROPIC_API_KEY=sk-ant-api03-AbCdEfGhIjKlMnOp_QrStUv-wx_yz is invalid',
      '    at src/client.ts:9:3',
    ].join('\n')

    const failure = parseFailure(leaky)

    for (const text of [failure.excerpt, String(failure.firstError)]) {
      assert.equal(text.includes(tail), false)
      assert.equal(text.includes('QrStUv-wx_yz'), false)
    }
    assert.match(String(failure.firstError), /^Error: OPENAI_API_KEY=\[redacted\] was rejected$/)
  })
})
