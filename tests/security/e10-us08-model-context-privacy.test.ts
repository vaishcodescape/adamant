import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isSensitiveRepositoryFile } from '../../server/agent/sensitive-paths.ts'
import { readTools } from '../../server/agent/repair-tools.ts'
import { readSources } from '../../server/agent/sources.ts'
import { parseFailure } from '../../server/agent/triage.ts'

describe('E10 US-08 — Model context privacy & pre-egress exclusions', () => {
  it('blocks sensitive credential, key, and .git paths across readSources and allows safe templates', async () => {
    for (const bad of [
      '.env',
      '.env.local',
      'apps/web/.env.production',
      '.npmrc',
      '.pypirc',
      'certs/tls.key',
      'certs/server.pem',
      '.aws/credentials',
      '.git/config',
      '../.env',
    ]) {
      assert.equal(isSensitiveRepositoryFile(bad), true, `Expected sensitive block on ${bad}`)
    }
    for (const ok of ['.env.example', '.env.sample', '.env.template', 'src/index.ts']) {
      assert.equal(isSensitiveRepositoryFile(ok), false, `Expected safe allow on ${ok}`)
    }

    const failure = parseFailure(
      [
        'Error: connect failed',
        '    at Object.<anonymous> (.env:2:1)',
        '    at Object.<anonymous> (src/app.ts:4:1)',
      ].join('\n'),
    )
    const files: Record<string, string> = {
      '.env': 'SECRET=sk-ant-secretvalue123456\nPORT=3000\n',
      'src/app.ts': [
        '// line 1',
        '// line 2',
        'const token = "ghp_1234567890abcdefghij"',
        'export const port = 3000',
      ].join('\n'),
    }
    const readPaths: string[] = []
    const sources = await readSources(async (rel) => {
      readPaths.push(rel)
      const text = files[rel]
      return text !== undefined ? { path: rel, text } : null
    }, failure)

    assert.equal(
      readPaths.includes('.env'),
      false,
      'Sensitive .env must not even be read into memory',
    )
    assert.equal(sources.length, 1)
    assert.equal(sources[0]?.path, 'src/app.ts')
    assert.equal(sources[0]?.text.includes('ghp_1234567890abcdefghij'), false)
    assert.equal(sources[0]?.text.includes('export const port = 3000'), true)
  })

  it('filters sensitive files out of list_files, blocks read_repo_file, and strips hits from search tools', async () => {
    const tools = readTools({
      listFiles: async () => ['.env', '.env.example', '.npmrc', 'src/main.ts', 'certs/private.key'],
      readFile: async (p) => {
        if (p === '.env') return { path: '.env', text: 'API_KEY=sk-proj-secret1234567890' }
        if (p === '.env.example') return { path: '.env.example', text: 'API_KEY=changeme\n' }
        if (p === 'src/main.ts') {
          return { path: 'src/main.ts', text: 'const k = "Bearer tokenSecretValue12345"\n' }
        }
        return null
      },
      search: async () =>
        [
          '.env:1:API_KEY=sk-proj-secret1234567890',
          '.npmrc:1://registry.npmjs.org/:_authToken=npm_secret123456789012',
          'src/main.ts:1:const k = "Bearer tokenSecretValue12345"',
        ].join('\n'),
      applyPatch: async () => {},
      resetToBase: async () => {},
    })

    const byName = new Map(tools.map((t) => [t.name, t]))

    const listOut = String(await byName.get('list_files')?.invoke({ under: null }))
    assert.equal(listOut.includes('.npmrc'), false)
    assert.equal(listOut.includes('certs/private.key'), false)
    assert.equal(listOut.includes('.env.example'), true)
    assert.equal(listOut.includes('src/main.ts'), true)

    const envRead = String(
      await byName.get('read_repo_file')?.invoke({ path: '.env', startLine: 1, lineCount: 10 }),
    )
    assert.match(envRead, /Access denied/)
    assert.equal(envRead.includes('sk-proj-secret'), false)

    const srcRead = String(
      await byName
        .get('read_repo_file')
        ?.invoke({ path: 'src/main.ts', startLine: 1, lineCount: 10 }),
    )
    assert.equal(srcRead.includes('tokenSecretValue12345'), false)

    const searchOut = String(await byName.get('search')?.invoke({ text: 'secret' }))
    assert.equal(searchOut.includes('.env:'), false)
    assert.equal(searchOut.includes('.npmrc:'), false)
    assert.equal(searchOut.includes('tokenSecretValue12345'), false)
    assert.equal(searchOut.includes('src/main.ts:1:'), true)
  })
})
