import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { describe, it } from 'node:test'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'

describe('E10 US-09 — Sandbox containment, privilege drop, network isolation & env hardening', () => {
  it('blocks host networking, custom unsafe network strings, root UIDs, and flag injection before spawn', async () => {
    const sandbox = new DockerSandbox({
      spawnFn: () => {
        throw new Error('Docker must never be spawned on unsafe sandbox options')
      },
    })

    for (const network of ['host', 'container:other', '--privileged']) {
      const res = await sandbox.run({
        workspacePath: process.cwd(),
        command: 'pnpm test',
        network,
      })
      assert.equal(res.success, false)
      assert.equal(res.reason, 'INVALID_ARGUMENT')
    }

    for (const user of ['0', '0:0', 'root', 'root:root', '--privileged']) {
      const res = await sandbox.run({
        workspacePath: process.cwd(),
        command: 'pnpm test',
        user,
      })
      assert.equal(res.success, false)
      assert.equal(res.reason, 'INVALID_ARGUMENT')
    }
  })

  it('drops newline-injected env keys and secret-shaped values from --env-file and locks hardened docker flags', async () => {
    let capturedArgs: string[] = []
    let capturedEnvFile = ''

    const sandbox = new DockerSandbox({
      spawnFn: (_cmd, args) => {
        capturedArgs = args
        const envFlagIdx = args.indexOf('--env-file')
        if (envFlagIdx !== -1) {
          const envPath = args[envFlagIdx + 1]
          if (envPath && fs.existsSync(envPath)) {
            capturedEnvFile = fs.readFileSync(envPath, 'utf8')
          }
        }
        const emitter = new EventEmitter() as EventEmitter & {
          stdout: EventEmitter & { setEncoding: (enc: string) => void }
          stderr: EventEmitter & { setEncoding: (enc: string) => void }
          kill: () => boolean
        }
        emitter.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} })
        emitter.stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} })
        emitter.kill = () => true
        process.nextTick(() => emitter.emit('close', 0))
        return emitter as unknown as ChildProcess
      },
    })

    const res = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'node --test',
      env: {
        SAFE_FLAG: 'enabled',
        GITHUB_TOKEN: 'ghp_1234567890abcdefghij',
        BENIGN_NAME: 'sk-ant-secretvalue123456',
        'INJECT\nLD_PRELOAD': '/tmp/evil.so',
      },
    })

    assert.equal(res.success, true)
    assert.ok(capturedArgs.includes('--network'))
    assert.ok(capturedArgs.includes('none'))
    assert.ok(capturedArgs.includes('--cap-drop'))
    assert.ok(capturedArgs.includes('ALL'))
    assert.ok(capturedArgs.includes('--security-opt'))
    assert.ok(capturedArgs.includes('no-new-privileges'))
    assert.ok(
      capturedArgs.some((arg) => arg.includes('/tmp:rw,noexec,nosuid,size=64m')),
      'tmpfs must forbid setuid & exec',
    )

    assert.equal(capturedEnvFile.includes('SAFE_FLAG=enabled'), true)
    assert.equal(capturedEnvFile.includes('GITHUB_TOKEN'), false)
    assert.equal(capturedEnvFile.includes('BENIGN_NAME'), false)
    assert.equal(capturedEnvFile.includes('LD_PRELOAD'), false)
  })
})
