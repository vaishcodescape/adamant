import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readTools, type Workbench } from '../../server/agent/repair-tools.ts'

function bench(): Workbench {
  return {
    listFiles: async () => ['src/app.ts', 'src/util.ts'],
    readFile: async (filePath) => ({
      path: filePath.replace(/\\/g, '/'),
      text: 'export const n = 1\n',
    }),
    search: async () => '',
    applyPatch: async () => {},
    resetToBase: async () => {},
  }
}

describe('repository tool paths', () => {
  it('accepts a Windows relative path and still rejects traversal and absolute paths', async () => {
    const tools = readTools(bench())
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const read = byName.get('read_repo_file')
    const list = byName.get('list_files')
    assert.ok(read)
    assert.ok(list)

    const body = String(
      await read.invoke({ path: 'src\\app.ts', startLine: null, lineCount: null }),
    )
    assert.match(body, /src\/app\.ts/)
    assert.match(body, /export const n = 1/)

    const listed = String(await list.invoke({ under: 'src\\' }))
    assert.match(listed, /src\/app\.ts/)
    assert.match(listed, /src\/util\.ts/)

    for (const filePath of [
      'src\\..\\secret',
      '..\\secret',
      'C:\\Windows\\system.ini',
      'C:foo\\bar',
      '\\\\server\\share\\secret',
      '/etc/passwd',
    ]) {
      await assert.rejects(
        () => read.invoke({ path: filePath, startLine: null, lineCount: null }),
        filePath,
      )
    }
  })
})
