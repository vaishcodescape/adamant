/**
 * M3-3 Phase C — Step C.2: Route Contract Extractor & Probe Harness Generator Tests
 *
 * Covers:
 * Part 1 — Route extraction:
 *   1. Express GET query parameter
 *   2. Express GET path parameter
 *   3. Fastify GET route
 *   4. Hono GET route
 *   5. POST route rejected
 *   6. Dynamic route rejected
 *   7. Wildcard route rejected
 *   8. Imported router prefix rejected
 *   9. Vulnerable helper without identifiable route rejected
 *   10. Ambiguous parameter data flow rejected
 *   11. Missing start script rejected
 *   12. Invalid source path rejected
 *   13. Port extraction and default behavior
 *   14. Document-root extraction where supported
 *
 * Part 1.B — Security Hardening Corrections (Route Extraction):
 *   15. Canonical containment: rejects symlink/junction pointing outside repository
 *   16. Canonical containment: accepts valid symlink/junction resolving inside repository
 *   17. Canonical containment: rejects missing source file
 *   18. Canonical containment: rejects unreadable / non-file source path
 *   19. Sink disambiguation: rejects two sinks using different query parameters
 *   20. Sink disambiguation: rejects two sinks using same parameter with different docRoots
 *   21. Sink disambiguation: selects vulnerable sink when other sink is static unconnected file
 *   22. Sink disambiguation: affectedLine selects intended sink among multiple candidates
 *   23. Sink disambiguation: missing affectedLine with multiple candidate sinks returns null
 *   24. Data-flow: rejects variable reassigned to safe value
 *   25. Data-flow: rejects conditionally reassigned variable
 *   26. Data-flow: rejects inner block shadowed variable
 *   27. Data-flow: rejects multiple possible assignments to mutable variable
 *   28. Data-flow: accepts immutable alias chain
 *   29. Framework safety: rejects Fastify path parameter (unsupported %2F decoding)
 *   30. Framework safety: rejects Hono path parameter (unsupported %2F decoding)
 *   31. Framework safety: accepts Express path parameter
 *
 * Part 2 — Harness generation:
 *   1. Query parameter payload construction
 *   2. Path parameter payload construction
 *   3. Baseline probe generation
 *   4. Legitimate-resource probe generation
 *   5. Canary probe generation
 *   6. Secondary /etc/passwd probe generation
 *   7. Canary token never appears in the request URL
 *   8. Response hashing and comparison
 *   9. Response-size limits
 *   10. Startup and request timeouts
 *   11. Child process termination paths
 *   12. Structured JSON output
 *   13. Non-zero exit for infrastructure errors
 *   14. Continuous stdout and stderr stream draining with 64KB log limit
 *   15. Direct spawn without shell wrapper and detached process group on POSIX
 *   16. Idempotent cleanup function
 */

import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, it, before, after } from 'node:test'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'
import type { SandboxExecutionOptions, ExtraMount } from '../../server/sandbox/types.ts'
import {
  extractRouteContract,
  generateReproHarness,
  generateSupervisorScript,
  calculateCanaryPath,
  discoverLegitimateResource,
  runWorkerReproductionCheck,
  selectNonOwnerUser,
  type RouteContract,
  HARNESS_RESULT_START,
  HARNESS_RESULT_END,
  DEFAULT_CONTAINER_PORT,
} from '../../server/security/worker-reproduction.ts'

describe('Worker Reproduction: Route Contract & Probe Harness (Step C.2)', () => {
  let tempDir: string

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-repro-test-'))
    await fs.chmod(tempDir, 0o755)
  })

  after(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  async function createFixture(
    fileName: string,
    content: string,
    pkgScripts: Record<string, string> = { start: 'node server.js' },
  ): Promise<{ filePath: string; workspaceRoot: string }> {
    const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'fixture-'))
    await fs.writeFile(
      path.join(fixtureDir, 'package.json'),
      JSON.stringify({ name: 'test-app', scripts: pkgScripts }),
      'utf8',
    )
    const filePath = path.join(fixtureDir, fileName)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, content, 'utf8')
    return { filePath: fileName, workspaceRoot: fixtureDir }
  }

  describe('Route Extraction', () => {
    it('1. extracts Express GET query parameter with docRoot', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        import path from 'node:path';
        const app = express();

        app.get('/download', (req, res) => {
          const file = req.query.file;
          const fullPath = path.join(__dirname, 'public', file);
          fs.readFile(fullPath, 'utf8', (err, data) => {
            res.send(data);
          });
        });

        app.listen(8080);
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 8, workspaceRoot)

      assert.ok(contract)
      assert.equal(contract.method, 'GET')
      assert.equal(contract.framework, 'express')
      assert.equal(contract.path, '/download')
      assert.equal(contract.paramType, 'query')
      assert.equal(contract.paramName, 'file')
      assert.equal(contract.port, 8080)
      assert.equal(contract.docRoot, 'public')
      assert.equal(contract.startCommand, 'npm start')
    })

    it('2. extracts Express GET path parameter', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        import path from 'node:path';
        const app = express();

        app.get('/files/:filename', (req, res) => {
          const name = req.params.filename;
          res.sendFile(path.resolve('uploads', name));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)

      assert.ok(contract)
      assert.equal(contract.method, 'GET')
      assert.equal(contract.framework, 'express')
      assert.equal(contract.path, '/files/:filename')
      assert.equal(contract.paramType, 'path')
      assert.equal(contract.paramName, 'filename')
      assert.equal(contract.port, DEFAULT_CONTAINER_PORT) // Default 3000
      assert.equal(contract.docRoot, 'uploads')
      assert.equal(contract.startCommand, 'npm start')
    })

    it('3. extracts Fastify GET route with request.query', async () => {
      const code = `
        import Fastify from 'fastify';
        import fs from 'node:fs/promises';
        const fastify = Fastify();

        fastify.get('/view', async (request, reply) => {
          const doc = request.query.doc;
          const content = await fs.readFile(doc);
          return reply.send(content);
        });

        fastify.listen(5000);
      `
      const { filePath, workspaceRoot } = await createFixture('app.js', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)

      assert.ok(contract)
      assert.equal(contract.method, 'GET')
      assert.equal(contract.framework, 'fastify')
      assert.equal(contract.path, '/view')
      assert.equal(contract.paramType, 'query')
      assert.equal(contract.paramName, 'doc')
      assert.equal(contract.port, 5000)
    })

    it('4. extracts Hono GET route with c.req.query', async () => {
      const code = `
        import { Hono } from 'hono';
        import fs from 'node:fs';
        const app = new Hono();

        app.get('/read', (c) => {
          const pathParam = c.req.query('path');
          const data = fs.readFileSync(pathParam);
          return c.text(data);
        });
      `
      const { filePath, workspaceRoot } = await createFixture('index.ts', code)
      const contract = await extractRouteContract(filePath, 6, workspaceRoot)

      assert.ok(contract)
      assert.equal(contract.method, 'GET')
      assert.equal(contract.framework, 'hono')
      assert.equal(contract.path, '/read')
      assert.equal(contract.paramType, 'query')
      assert.equal(contract.paramName, 'path')
    })

    it('5. rejects POST route', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.post('/upload', (req, res) => {
          const file = req.query.file;
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 6, workspaceRoot)

      assert.equal(contract, null)
    })

    it('6. rejects dynamic route paths (template expressions or variables)', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        const base = '/api';

        app.get(base + '/download', (req, res) => {
          const file = req.query.file;
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)

      assert.equal(contract, null)
    })

    it('7. rejects wildcard routes', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/files/*', (req, res) => {
          const file = req.query.file;
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 5, workspaceRoot)

      assert.equal(contract, null)
    })

    it('8. rejects imported router prefix chains (e.g. app.use("/api", router))', async () => {
      const code = `
        import express from 'express';
        import router from './router';
        const app = express();

        app.use('/api', router);
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 5, workspaceRoot)

      assert.equal(contract, null)
    })

    it('9. rejects vulnerable helper without identifiable route', async () => {
      const code = `
        import fs from 'node:fs';

        export function readUserFile(userInput: string) {
          return fs.readFileSync(userInput, 'utf8');
        }
      `
      const { filePath, workspaceRoot } = await createFixture('helper.ts', code)
      const contract = await extractRouteContract(filePath, 4, workspaceRoot)

      assert.equal(contract, null)
    })

    it('10. rejects ambiguous parameter data flow (sink uses disconnected variable)', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/file', (req, res) => {
          const userParam = req.query.name;
          const staticFile = 'constant.txt';
          fs.readFile(staticFile, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)

      assert.equal(contract, null)
    })

    it('11. rejects missing package.json start script', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
      `
      // Package with only test script, no start
      const { filePath, workspaceRoot } = await createFixture('server.ts', code, { test: 'vitest' })
      const contract = await extractRouteContract(filePath, 5, workspaceRoot)

      assert.equal(contract, null)
    })

    it('12. rejects invalid or escaping source path', async () => {
      const contract = await extractRouteContract('../../../etc/passwd', 1, tempDir)
      assert.equal(contract, null)
    })

    it('13. extracts port literal or defaults to 3000', async () => {
      const codeWithPort = `
        app.get('/a', (req, res) => { fs.readFile(req.query.x, () => res.send('ok')); });
        app.listen(9000);
      `
      const fixtureWithPort = await createFixture('p1.js', codeWithPort)
      const contract1 = await extractRouteContract(
        fixtureWithPort.filePath,
        2,
        fixtureWithPort.workspaceRoot,
      )
      assert.ok(contract1)
      assert.equal(contract1.port, 9000)

      const codeWithoutPort = `
        app.get('/a', (req, res) => { fs.readFile(req.query.x, () => res.send('ok')); });
        app.listen(process.env.PORT || 3000);
      `
      const fixtureWithoutPort = await createFixture('p2.js', codeWithoutPort)
      const contract2 = await extractRouteContract(
        fixtureWithoutPort.filePath,
        2,
        fixtureWithoutPort.workspaceRoot,
      )
      assert.ok(contract2)
      assert.equal(contract2.port, DEFAULT_CONTAINER_PORT)
    })

    it('14. extracts document root from path.join / path.resolve where present', async () => {
      const code = `
        app.get('/download', (req, res) => {
          const file = req.query.file;
          const target = path.join(__dirname, 'static_assets', file);
          fs.readFile(target, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('doc.js', code)
      const contract = await extractRouteContract(filePath, 4, workspaceRoot)
      assert.ok(contract)
      assert.equal(contract.docRoot, 'static_assets')
    })

    // --- Part 1.B: Security Hardening Corrections ---

    it('15. rejects symlink/junction pointing outside repository', async () => {
      const outsideDir = await fs.mkdtemp(path.join(tempDir, 'outside-'))
      const outsideServer = path.join(outsideDir, 'server.js')
      await fs.writeFile(
        outsideServer,
        "app.get('/a', (req, res) => { fs.readFile(req.query.x, () => res.send('ok')); });",
        'utf8',
      )

      const { workspaceRoot } = await createFixture('dummy.js', '// dummy')
      const linkPath = path.join(workspaceRoot, 'ext_link')
      // Create junction to outsideDir
      await fs.symlink(outsideDir, linkPath, 'junction')

      const contract = await extractRouteContract('ext_link/server.js', 1, workspaceRoot)
      assert.equal(contract, null)
    })

    it('16. accepts valid symlink/junction resolving inside repository', async () => {
      const { workspaceRoot } = await createFixture(
        'src/server.js',
        "import express from 'express';\napp.get('/a', (req, res) => { fs.readFile(req.query.x, () => res.send('ok')); });",
      )
      const linkPath = path.join(workspaceRoot, 'link_src')
      const targetDir = path.join(workspaceRoot, 'src')
      await fs.symlink(targetDir, linkPath, 'junction')

      const contract = await extractRouteContract('link_src/server.js', 2, workspaceRoot)
      assert.ok(contract)
      assert.equal(contract.path, '/a')
      assert.equal(contract.paramName, 'x')
    })

    it('17. rejects missing source file', async () => {
      const { workspaceRoot } = await createFixture('server.js', '// ok')
      const contract = await extractRouteContract('does-not-exist.js', 1, workspaceRoot)
      assert.equal(contract, null)
    })

    it('18. rejects unreadable or non-file source path (e.g. directory)', async () => {
      const { workspaceRoot } = await createFixture('server.js', '// ok')
      const subDir = path.join(workspaceRoot, 'mydir')
      await fs.mkdir(subDir, { recursive: true })
      const contract = await extractRouteContract('mydir', 1, workspaceRoot)
      assert.equal(contract, null)
    })

    it('19. rejects two sinks using different query parameters when affectedLine is missing', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/multi', (req, res) => {
          fs.readFile(req.query.fileA, () => {});
          fs.readFile(req.query.fileB, () => {});
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, undefined, workspaceRoot)
      assert.equal(contract, null)
    })

    it('20. rejects two sinks using same parameter with different docRoots when affectedLine is missing', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        import path from 'node:path';
        const app = express();

        app.get('/multi-doc', (req, res) => {
          const file = req.query.file;
          fs.readFile(path.join('dirA', file), () => {});
          fs.readFile(path.join('dirB', file), () => {});
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, undefined, workspaceRoot)
      assert.equal(contract, null)
    })

    it('21. selects vulnerable sink when other sink is static unconnected file', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/static-and-vuln', (req, res) => {
          fs.readFile('header.html', () => {});
          fs.readFile(req.query.file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, undefined, workspaceRoot)
      assert.ok(contract)
      assert.equal(contract.paramName, 'file')
      assert.equal(contract.paramType, 'query')
    })

    it('22. affectedLine selects intended sink among multiple candidates', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/targeted', (req, res) => {
          fs.readFile(req.query.fileA, () => {});
          fs.readFile(req.query.fileB, () => {});
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      // Line 7 is fs.readFile(req.query.fileA)
      const contractA = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.ok(contractA)
      assert.equal(contractA.paramName, 'fileA')

      // Line 8 is fs.readFile(req.query.fileB)
      const contractB = await extractRouteContract(filePath, 8, workspaceRoot)
      assert.ok(contractB)
      assert.equal(contractB.paramName, 'fileB')
    })

    it('23. missing affectedLine with multiple candidate sinks returns null', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/ambiguous', (req, res) => {
          fs.readFile(req.query.alpha, () => {});
          fs.readFile(req.query.beta, () => {});
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, undefined, workspaceRoot)
      assert.equal(contract, null)
    })

    it('24. rejects variable reassigned to safe value', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/reassigned', (req, res) => {
          let file = req.query.file;
          file = 'safe.txt';
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.equal(contract, null)
    })

    it('25. rejects conditionally reassigned variable', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/cond-reassigned', (req, res) => {
          let file = req.query.file;
          if (req.query.override) {
            file = 'override.txt';
          }
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.equal(contract, null)
    })

    it('26. rejects inner block shadowed variable', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/shadowed', (req, res) => {
          const file = req.query.file;
          if (true) {
            const file = 'safe_shadow.txt';
            fs.readFile(file, () => res.send('ok'));
          }
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 9, workspaceRoot)
      assert.equal(contract, null)
    })

    it('27. rejects multiple possible assignments to mutable variable', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/branch-assign', (req, res) => {
          let file;
          if (req.query.mode === 'a') {
            file = req.query.first;
          } else {
            file = req.query.second;
          }
          fs.readFile(file, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 8, workspaceRoot)
      assert.equal(contract, null)
    })

    it('28. accepts immutable alias chain', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/alias-chain', (req, res) => {
          const file = req.query.file;
          const intermediate = file;
          const target = intermediate;
          fs.readFile(target, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 8, workspaceRoot)
      assert.ok(contract)
      assert.equal(contract.paramName, 'file')
      assert.equal(contract.paramType, 'query')
    })

    it('29. rejects Fastify path parameter (unsupported %2F decoding)', async () => {
      const code = `
        import Fastify from 'fastify';
        import fs from 'node:fs/promises';
        const fastify = Fastify();

        fastify.get('/files/:filename', async (request, reply) => {
          const name = request.params.filename;
          const content = await fs.readFile(name);
          return reply.send(content);
        });
      `
      const { filePath, workspaceRoot } = await createFixture('app.js', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.equal(contract, null)
    })

    it('30. rejects Hono path parameter (unsupported %2F decoding)', async () => {
      const code = `
        import { Hono } from 'hono';
        import fs from 'node:fs';
        const app = new Hono();

        app.get('/files/:filename', (c) => {
          const name = c.req.param('filename');
          const data = fs.readFileSync(name);
          return c.text(data);
        });
      `
      const { filePath, workspaceRoot } = await createFixture('index.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.equal(contract, null)
    })

    it('31. accepts Express path parameter', async () => {
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();

        app.get('/docs/:docId', (req, res) => {
          const id = req.params.docId;
          fs.readFile(id, () => res.send('ok'));
        });
      `
      const { filePath, workspaceRoot } = await createFixture('server.ts', code)
      const contract = await extractRouteContract(filePath, 7, workspaceRoot)
      assert.ok(contract)
      assert.equal(contract.framework, 'express')
      assert.equal(contract.paramType, 'path')
      assert.equal(contract.paramName, 'docId')
    })
  })

  describe('Probe Harness Generator', () => {
    const queryContract: RouteContract = {
      method: 'GET',
      framework: 'express',
      path: '/api/v1/download',
      paramType: 'query',
      paramName: 'filename',
      port: 8080,
      docRoot: 'public',
      startCommand: 'npm start',
    }

    const pathContract: RouteContract = {
      method: 'GET',
      framework: 'express',
      path: '/files/:doc',
      paramType: 'path',
      paramName: 'doc',
      port: 3000,
      startCommand: 'npm start',
    }

    it('1. generates query parameter payload construction in buildRequestPath', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /PARAM_TYPE = "query"/)
      assert.match(source, /PARAM_NAME = "filename"/)
      assert.match(source, /ROUTE_PATH \+ separator \+ PARAM_NAME \+ '=' \+ payload/)
    })

    it('2. generates path parameter payload construction in buildRequestPath', () => {
      const source = generateReproHarness(pathContract)
      assert.match(source, /PARAM_TYPE = "path"/)
      assert.match(source, /PARAM_NAME = "doc"/)
      assert.match(source, /ROUTE_PATH\.replace\(':' \+ PARAM_NAME, encodedSegment\)/)
    })

    it('3. generates baseline differential probe using crypto.randomUUID()', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /const baselineId = 'adamant-baseline-404-' \+ crypto\.randomUUID\(\)/)
      assert.match(source, /baselineRes = await sendHttpRequest\(baselinePath\)/)
      assert.match(source, /hash: sha256\(body\)/)
    })

    it('4. generates legitimate-resource sanity probe checking 401/403/500', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /const legitimatePath = buildRequestPath\('static\/index\.html'\)/)
      assert.match(source, /\[401, 403, 500\]\.includes\(legitimateRes\.statusCode\)/)
      assert.match(source, /endpoint auth-gated or broken/)
    })

    it('5. generates canary disclosure probe and checks cryptographic token', () => {
      const source = generateReproHarness(queryContract)
      assert.match(
        source,
        /const canaryPayload = '\.\.\/\.\.\/\.\.\/\.\.\/adamant-canary\/proof\.txt'/,
      )
      assert.match(source, /CANARY_PATH = "\/adamant-canary\/proof\.txt"/)
      assert.match(source, /canaryRes\.hash !== baselineRes\.hash/)
      assert.match(source, /canaryRes\.body\.includes\(canaryToken\)/)
      assert.doesNotMatch(source, /canaryRes\.statusCode === 200/)
      assert.match(source, /status: 'reproduced'/)
    })

    it('6. generates secondary /etc/passwd disclosure probe without marking reproduced', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /const passwdPayload = '\.\.\/\.\.\/\.\.\/\.\.\/etc\/passwd'/)
      assert.match(
        source,
        /const passwdRegex = \/\^root:x\?:0:0:\[\^:\]\*:\[\^:\]\*:\[\^\\n\]\+\/m/,
      )
      assert.match(source, /const passwdSecondary = \/\(daemon\|bin\|sys\|nobody\|node\):x\?:/)
      assert.match(source, /!passwdRes\.body\.includes\('<html'\)/)
      assert.match(source, /!passwdRes\.body\.includes\('{"'\)/)
      // When passwd matches without canary, verdict must be 'inconclusive' with secondary evidence
      assert.match(source, /Secondary \/etc\/passwd matched but canary disclosure was unconfirmed/)
    })

    it('7. verifies canary secret token is NEVER included in request URL or headers', () => {
      const source = generateReproHarness(queryContract)
      // Canary path sent in request must be the relative filename, never the secret token
      assert.doesNotMatch(source, /canaryToken \+/)
      assert.doesNotMatch(source, /\+ canaryToken/)
      assert.doesNotMatch(source, /buildRequestPath\(canaryToken\)/)
    })

    it('8. implements SHA-256 response hashing and comparison with baseline', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /function sha256\(data\)/)
      assert.match(source, /crypto\.createHash\('sha256'\)\.update\(data\)\.digest\('hex'\)/)
      assert.match(source, /canaryRes\.hash !== baselineRes\.hash/)
    })

    it('9. enforces 1MB response size limit to prevent memory exhaustion', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /const MAX_RESPONSE_BYTES = 1024 \* 1024/)
      assert.match(source, /totalBytes \+= chunk\.length/)
      assert.match(source, /if \(totalBytes <= MAX_RESPONSE_BYTES\)/)
      assert.match(source, /req\.destroy\(\)/)
    })

    it('10. enforces bounded startup timeout (10s) and probe timeout (5s)', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /const STARTUP_TIMEOUT_MS = 10000/)
      assert.match(source, /const PROBE_TIMEOUT_MS = 5000/)
      assert.match(source, /timeout: PROBE_TIMEOUT_MS/)
    })

    it('11. generates robust child process termination on success, failure, and SIGTERM/SIGINT', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /function cleanup\(\)/)
      assert.match(source, /child\.kill\('SIGTERM'\)/)
      assert.match(source, /child\.kill\('SIGKILL'\)/)
      assert.match(source, /process\.on\('SIGTERM'/)
      assert.match(source, /process\.on\('SIGINT'/)
      assert.match(source, /finally\s*\{\s*cleanup\(\);?\s*\}/)
    })

    it('12. emits structured JSON delimited with unique harness markers', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, new RegExp(HARNESS_RESULT_START))
      assert.match(source, new RegExp(HARNESS_RESULT_END))
      assert.match(source, /console\.log\(HARNESS_RESULT_START\)/)
      assert.match(source, /console\.log\(JSON\.stringify\(data, null, 2\)\)/)
      assert.match(source, /console\.log\(HARNESS_RESULT_END\)/)
    })

    it('13. exits with non-zero code on infrastructure failure (startup timeout or child crash)', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /child\.on\('error'/)
      assert.match(source, /status: 'error'/)
      assert.match(source, /process\.exit\(1\)/)
      assert.match(source, /status: 'inconclusive'/)
    })

    it('14. drains stdout and stderr continuously with 64KB log limit', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /function drainStream\(stream\)/)
      assert.match(source, /drainStream\(child\.stdout\)/)
      assert.match(source, /drainStream\(child\.stderr\)/)
      assert.match(source, /const MAX_LOG_BYTES = 64 \* 1024/)
      assert.match(source, /if \(serverLogs\.length < MAX_LOG_BYTES\)/)
      assert.match(source, /data\.serverLogs = serverLogs/)
    })

    it('15. spawns process directly without shell wrapper and uses detached process group on POSIX', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /shell: false/)
      assert.match(source, /detached: process\.platform !== 'win32'/)
      assert.match(source, /const npmCmd = process\.platform === 'win32' \? 'npm\.cmd' : 'npm'/)
      assert.match(source, /process\.kill\(-child\.pid, 'SIGTERM'\)/)
      assert.match(source, /process\.kill\(-child\.pid, 'SIGKILL'\)/)
    })

    it('16. enforces idempotent cleanup guard', () => {
      const source = generateReproHarness(queryContract)
      assert.match(source, /let cleanedUp = false/)
      assert.match(source, /if \(cleanedUp\) return/)
      assert.match(source, /cleanedUp = true/)
    })
  })

  describe('Step C.3: Docker Container Execution & Verification', () => {
    const dummyContract: RouteContract = {
      method: 'GET',
      framework: 'express',
      path: '/download',
      paramType: 'query',
      paramName: 'file',
      port: 3000,
      docRoot: 'public',
      startCommand: 'npm start',
    }

    const TARGET_SHA = '1234567890abcdef1234567890abcdef12345678'

    it('1. calculates dynamic relative canary path across different document roots', () => {
      // 1. Root workspace
      const fromRoot = calculateCanaryPath(undefined, 'proof-123.txt')
      assert.ok(fromRoot)
      assert.equal(fromRoot.rawRelative, '../adamant-canary/proof-123.txt')

      // 2. Single nested folder
      const fromPublic = calculateCanaryPath('public', 'proof-123.txt')
      assert.ok(fromPublic)
      assert.equal(fromPublic.rawRelative, '../../adamant-canary/proof-123.txt')

      // 3. Deeply nested folder
      const fromDeep = calculateCanaryPath('src/assets/files', 'proof-123.txt')
      assert.ok(fromDeep)
      assert.equal(fromDeep.rawRelative, '../../../../adamant-canary/proof-123.txt')

      // 4. Escaping or invalid path fails closed
      const escaping = calculateCanaryPath('../../../etc', 'proof-123.txt')
      assert.equal(escaping, null)
    })

    it('2. discovers legitimate resource under document root and ignores sensitive files', async () => {
      const repoDir = await fs.mkdtemp(path.join(tempDir, 'legit-repo-'))
      const publicDir = path.join(repoDir, 'public')
      await fs.mkdir(publicDir, { recursive: true })

      // Create ignored sensitive files
      await fs.writeFile(path.join(publicDir, '.env'), 'SECRET=123')
      await fs.writeFile(path.join(publicDir, 'secret_key.pem'), 'KEY')

      // Initially empty of safe files -> returns null
      const emptyResult = await discoverLegitimateResource(repoDir, 'public')
      assert.equal(emptyResult, null)

      // Add a safe priority file (robots.txt)
      await fs.writeFile(path.join(publicDir, 'robots.txt'), 'User-agent: *')
      const discoveredRobots = await discoverLegitimateResource(repoDir, 'public')
      assert.equal(discoveredRobots, 'robots.txt')

      // Add higher priority index.html
      await fs.writeFile(path.join(publicDir, 'index.html'), '<html>ok</html>')
      const discoveredIndex = await discoverLegitimateResource(repoDir, 'public')
      assert.equal(discoveredIndex, 'index.html')
    })

    it('3. verifies canary directory mode and file read access', async () => {
      const canaryDir = await fs.mkdtemp(path.join(tempDir, 'canary-perm-'))
      const canaryFile = path.join(canaryDir, 'proof-abc.txt')
      const token = 'secret-token-123'

      await fs.writeFile(canaryFile, token, { mode: 0o444 })
      await fs.chmod(canaryDir, 0o111)

      // Reading known file succeeds
      const readContent = await fs.readFile(canaryFile, 'utf8')
      assert.equal(readContent, token)

      // On POSIX systems, readdir on 0111 directory is denied with EACCES
      if (process.platform !== 'win32') {
        await assert.rejects(
          async () => {
            await fs.readdir(canaryDir)
          },
          (err: unknown) => (err as NodeJS.ErrnoException).code === 'EACCES',
        )
      }

      // Cleanup
      await fs.chmod(canaryDir, 0o700)
      await fs.rm(canaryDir, { recursive: true, force: true })
    })

    it('4. supervisor script generator enforces Requirement A (baseline disclosure rejection)', () => {
      const script = generateSupervisorScript(dummyContract, {
        canaryFileName: 'proof-xyz.txt',
        canaryRelativePayload: '../../adamant-canary/proof-xyz.txt',
        legitimateResource: 'index.html',
        canaryToken: 'canary-secret-123',
      })

      // A canary in the baseline is not a clean miss.
      assert.match(script, /if \(canaryToken && baselineRes\.body\.includes\(canaryToken\)\)/)
      assert.match(script, /Baseline response disclosed the canary token/)
      assert.match(
        script,
        /status: 'inconclusive',\s*reason: 'Baseline response disclosed the canary token/,
      )

      // Legitimate probe
      assert.match(script, /buildRequestPath\(LEGITIMATE_RESOURCE\)/)

      // A canary in the traversal body counts even when the status is not 200.
      assert.match(script, /!baselineRes\.body\.includes\(canaryToken\)/)
      assert.doesNotMatch(script, /canaryRes\.statusCode === 200/)
      assert.match(script, /canaryRes\.hash !== baselineRes\.hash/)
      assert.match(script, /canaryRes\.body\.includes\(canaryToken\)/)

      // Canary token never in request
      assert.doesNotMatch(script, /buildRequestPath\(canaryToken\)/)
    })

    it('4.b supervisor script includes ESM compatibility bridge for .mjs execution', () => {
      const script = generateSupervisorScript(dummyContract, {
        canaryFileName: 'proof-xyz.txt',
        canaryRelativePayload: '../../adamant-canary/proof-xyz.txt',
        legitimateResource: 'index.html',
        canaryToken: 'canary-secret-123',
      })

      assert.match(script, /import\s*\{\s*createRequire\s*\}\s*from\s*['"]node:module['"]/)
      assert.match(script, /const\s+require\s*=\s*createRequire\(import\.meta\.url\)/)

      // Verify syntax via node --input-type=module --check
      assert.doesNotThrow(() => {
        execFileSync(process.execPath, ['--input-type=module', '--check'], {
          input: script,
          encoding: 'utf8',
        })
      })
    })

    it('4.c supervisor script startup or syntax crash causes fail-closed execution_error', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'sup-crash-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )

      let findingStatusSet: string | null = null
      const mockSecurityStore = {
        markFindingStatus: async (_id: string, status: 'open' | 'reproduced') => {
          findingStatusSet = status
        },
      }

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.networkContainer) {
            return {
              success: false,
              exitCode: 1,
              stdout: '',
              stderr: 'ReferenceError: require is not defined in ES module scope',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: 'c-1',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-sup-crash',
        finding: {
          findingId: 'f-sup-crash',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
        securityStore: mockSecurityStore,
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /ReferenceError: require is not defined/i)
      assert.equal(findingStatusSet, 'open')
    })

    it('5. runWorkerReproductionCheck rejects invalid or missing targetSha', async () => {
      const result = await runWorkerReproductionCheck({
        runId: 'run-invalid-sha',
        finding: {
          findingId: 'f-1',
          affectedFile: 'server.js',
          targetSha: 'not-a-sha',
        },
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Invalid or missing targetSha/)
    })

    it('6. runWorkerReproductionCheck reports execution_error when Docker is unavailable', async () => {
      const mockDocker = {
        unavailable: async () => 'Docker daemon is not running',
        run: async () => ({
          success: false,
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: 0,
          reason: 'INFRA_FAILURE' as const,
        }),
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-docker-unavail',
        finding: {
          findingId: 'f-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        docker: mockDocker,
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.equal(result.reason, 'Docker daemon is not running')
    })

    it('7. runWorkerReproductionCheck returns inconclusive when route contract cannot be extracted', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'no-route-repo-'))
      await fs.writeFile(path.join(fixtureDir, 'server.js'), '// no route')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const mockDocker = {
        unavailable: async () => null,
        run: async () => ({
          success: true,
          exitCode: 0,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: 0,
          reason: 'COMPLETED' as const,
        }),
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-no-route',
        finding: {
          findingId: 'f-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'inconclusive')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Could not extract deterministic route contract/)
    })

    it('8. runWorkerReproductionCheck returns inconclusive when no legitimate resource exists', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'no-legit-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      const mockDocker = {
        unavailable: async () => null,
        run: async () => ({
          success: true,
          exitCode: 0,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: 0,
          reason: 'COMPLETED' as const,
        }),
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-no-legit',
        finding: {
          findingId: 'f-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'inconclusive')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /No legitimate test resource discovered/)
    })

    it('9. runWorkerReproductionCheck returns execution_error when dependency installation fails', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'install-fail-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.command.includes('npm ci')) {
            return {
              success: false,
              exitCode: 1,
              stdout: '',
              stderr: 'npm ERR! code ERESOLVE',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-install-fail',
        finding: {
          findingId: 'f-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Dependency installation container failed/)
    })

    it('10. dual-container execution: successfully reproduces vulnerability and updates finding status', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'success-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      let appContainerStarted = false
      let supervisorJoinedNetwork = false
      let removedRunContainersCalled = false

      const supervisorStdout = [
        'probe starting...',
        HARNESS_RESULT_START,
        JSON.stringify({
          status: 'reproduced',
          evidence: {
            proofType: 'canary',
            baselineStatus: 404,
            baselineHash: 'hash-baseline',
            traversalStatus: 200,
            traversalHash: 'hash-traversal',
          },
        }),
        HARNESS_RESULT_END,
      ].join('\n')

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.command.includes('npm ci')) {
            return {
              success: true,
              exitCode: 0,
              stdout: 'added 50 packages',
              stderr: '',
              timedOut: false,
              durationMs: 100,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.detached) {
            appContainerStarted = true
            assert.strictEqual(opts.network, 'none')
            assert.strictEqual(opts.readOnlyWorkspace, true)
            assert.ok(
              opts.extraMounts?.some(
                (m: ExtraMount) => m.containerPath === '/adamant-canary' && m.readonly === true,
              ),
            )
            return {
              success: true,
              exitCode: 0,
              stdout: 'app-container-id-12345',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.networkContainer) {
            supervisorJoinedNetwork = true
            assert.match(opts.networkContainer, /^adamant-app-/)
            assert.strictEqual(opts.command, 'node repro-supervisor.mjs')
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 150,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {
          removedRunContainersCalled = true
        },
      }

      let findingStatusSet: string | null = null
      const mockSecurityStore = {
        markFindingStatus: async (_id: string, status: 'open' | 'reproduced') => {
          findingStatusSet = status
        },
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-success',
        finding: {
          findingId: 'finding-repro-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        securityStore: mockSecurityStore,
        docker: mockDocker,
      })

      assert.equal(result.status, 'reproduced')
      assert.equal(result.reproduced, true)
      assert.equal(result.evidence?.proofType, 'canary')
      assert.equal(findingStatusSet, 'reproduced')
      assert.ok(appContainerStarted)
      assert.ok(supervisorJoinedNetwork)
      assert.ok(removedRunContainersCalled)
    })

    it('11. dual-container execution: negative reproduction leaves finding status as open', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'neg-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const supervisorStdout = [
        HARNESS_RESULT_START,
        JSON.stringify({
          status: 'not_reproduced',
          reason: 'Traversal returned 404 same as baseline',
          evidence: {
            baselineStatus: 404,
            canaryStatus: 404,
          },
        }),
        HARNESS_RESULT_END,
      ].join('\n')

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.networkContainer) {
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 100,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      let findingStatusSet: string | null = null
      const mockSecurityStore = {
        markFindingStatus: async (_id: string, status: 'open' | 'reproduced') => {
          findingStatusSet = status
        },
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-not-reproduced',
        finding: {
          findingId: 'finding-neg-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        securityStore: mockSecurityStore,
        docker: mockDocker,
      })

      assert.equal(result.status, 'not_reproduced')
      assert.equal(result.reproduced, false)
      assert.equal(findingStatusSet, 'open')
    })

    it('12. targetSha mismatch on git checkout fails closed with execution_error', async () => {
      const mockGitExec = async (args: readonly string[], options: { cwd: string }) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n', stderr: '' }
        }
        const checkout = args[3]
        if (args[0] === 'worktree' && args[1] === 'add' && checkout) {
          // What `worktree add` leaves: a `.git` file naming a directory inside the mirror.
          const gitDir = path.join(options.cwd, 'worktrees', path.basename(checkout))
          await fs.mkdir(gitDir, { recursive: true })
          await fs.writeFile(path.join(checkout, '.git'), `gitdir: ${gitDir}\n`)
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-sha-mismatch',
        finding: {
          findingId: 'f-mismatch',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        repository: {
          owner: 'acme',
          name: 'project',
          token: async () => 'test-token',
        },
        gitExec: mockGitExec,
        docker: {
          unavailable: async () => null,
          run: async () => ({
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }),
          removeRunContainers: async () => {},
        },
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /does not match targetSha/)
    })

    it('13. supervisor container timeout returns inconclusive', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'sup-timeout-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.networkContainer) {
            return {
              success: false,
              exitCode: null,
              stdout: '',
              stderr: 'Container execution timed out and was killed.',
              timedOut: true,
              durationMs: 30000,
              reason: 'TIMEOUT' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-sup-timeout',
        finding: {
          findingId: 'f-timeout',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'inconclusive')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Probe supervisor timed out/)
    })

    it('14. application container startup crash returns execution_error', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'app-crash-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.detached) {
            return {
              success: false,
              exitCode: 1,
              stdout: '',
              stderr: 'Error: Cannot find module express',
              timedOut: false,
              durationMs: 100,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-app-crash',
        finding: {
          findingId: 'f-crash',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Application container failed to start/)
    })

    it('15. safe ephemeral npm cache copy protects persistent cache', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'cache-safe-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const persistentCacheDir = await fs.mkdtemp(path.join(tempDir, 'persistent-cache-'))
      await fs.writeFile(path.join(persistentCacheDir, 'cached-entry.txt'), 'original content')

      let mountedCacheDir: string | null = null

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.command.includes('npm ci')) {
            mountedCacheDir = opts.cacheDir ?? null
            assert.notStrictEqual(opts.cacheDir, persistentCacheDir)
            return {
              success: true,
              exitCode: 0,
              stdout: 'ok',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: `${HARNESS_RESULT_START}\n{"status":"reproduced"}\n${HARNESS_RESULT_END}`,
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      await runWorkerReproductionCheck({
        runId: 'run-cache-safe',
        finding: {
          findingId: 'f-cache',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        cacheDir: persistentCacheDir,
        docker: mockDocker,
      })

      // Persistent cache untouched
      const persistentContent = await fs.readFile(
        path.join(persistentCacheDir, 'cached-entry.txt'),
        'utf8',
      )
      assert.equal(persistentContent, 'original content')

      // Ephemeral cache was cleaned up
      assert.ok(mountedCacheDir)
      assert.equal(
        await fs.access(mountedCacheDir).then(
          () => true,
          () => false,
        ),
        false,
      )
    })

    it('16. cleanup is always guaranteed even when unexpected exception occurs', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'cleanup-fail-repo-'))
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      let removeRunContainersCalled = false

      const mockDocker = {
        unavailable: async () => null,
        run: async () => {
          throw new Error('Fatal engine socket failure')
        },
        removeRunContainers: async () => {
          removeRunContainersCalled = true
        },
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-cleanup-guard',
        finding: {
          findingId: 'f-cleanup',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'execution_error')
      assert.match(result.reason ?? '', /Fatal engine socket failure/)
      assert.ok(removeRunContainersCalled)
    })

    it('catches securityStore failure during error cleanup and logs diagnostic error without crashing', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'repro-store-err-'))
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `const express = require('express');
const app = express();
app.get('/files', (req, res) => {
  res.sendFile(req.query.file);
});
app.listen(3000);`,
      )
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      const logged: Array<{ message: string; meta?: Record<string, unknown> | undefined }> = []
      const mockLogger = {
        info: (msg: string, meta?: Record<string, unknown>) => {
          logged.push({ message: msg, ...(meta ? { meta } : {}) })
        },
      }

      const mockDocker = {
        unavailable: async () => null,
        run: async () => {
          throw new Error('Docker daemon failed')
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-store-err-1',
        finding: {
          findingId: 'finding-store-err-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
        logger: mockLogger,
        securityStore: {
          markFindingStatus: async () => {
            throw new Error(
              'postgres://user:pass@db.internal:5432/adamant insert into findings failed',
            )
          },
        },
      })

      assert.equal(result.status, 'execution_error')
      assert.match(result.reason ?? '', /Docker daemon failed/)
      assert.equal(logged.length, 1)
      assert.equal(logged[0]?.message, 'graph_step failed to update finding status')
      assert.equal(logged[0]?.meta?.['runId'], 'run-store-err-1')
      assert.equal(logged[0]?.meta?.['findingId'], 'finding-store-err-1')
      assert.equal(logged[0]?.meta?.['targetStatus'], 'open')
      assert.ok(!JSON.stringify(logged[0]?.meta).includes('pass@db.internal'))
      assert.ok(!JSON.stringify(logged[0]?.meta).includes('insert into findings'))
      assert.ok(JSON.stringify(logged[0]?.meta).includes('[redacted-db-url]'))
    })

    it('17. enforces Linux-compatible non-owner UID permissions across workspace, cache, supervisor, and canary', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'perm-check-repo-'))
      const initialMode = 0o755
      await fs.chmod(fixtureDir, initialMode)
      const code = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      await fs.writeFile(path.join(fixtureDir, 'server.js'), code)
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )

      let installUser: string | undefined
      let installWorkspaceMode: number | null = null
      let nodeModulesMode: number | null = null
      let cacheMode: number | null = null
      let supervisorDirMode: number | null = null
      let supervisorScriptMode: number | null = null
      let canaryDirMode: number | null = null
      let canaryFileMode: number | null = null
      let supervisorReadOnlyWorkspace: boolean | undefined

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (!opts.networkContainer && !opts.detached) {
            // Stage 1: Dependency Installation Container
            installUser = opts.user
            if (opts.workspacePath) {
              const wsStat = await fs.stat(opts.workspacePath)
              installWorkspaceMode = wsStat.mode & 0o777
              const nmStat = await fs.stat(path.join(opts.workspacePath, 'node_modules'))
              nodeModulesMode = nmStat.mode & 0o777
            }
            if (opts.cacheDir) {
              const cStat = await fs.stat(opts.cacheDir)
              cacheMode = cStat.mode & 0o777
            }
            return {
              success: true,
              exitCode: 0,
              stdout: '',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.detached) {
            // Stage 2: Application Container
            return {
              success: true,
              exitCode: 0,
              stdout: 'app-c1',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.networkContainer) {
            // Stage 2: Probe Supervisor Container
            supervisorReadOnlyWorkspace = opts.readOnlyWorkspace
            if (opts.workspacePath) {
              const sStat = await fs.stat(opts.workspacePath)
              supervisorDirMode = sStat.mode & 0o777
              const scriptStat = await fs.stat(
                path.join(opts.workspacePath, 'repro-supervisor.mjs'),
              )
              supervisorScriptMode = scriptStat.mode & 0o777
            }
            const canaryMount = opts.extraMounts?.find((m) => m.containerPath === '/adamant-canary')
            if (canaryMount) {
              const canDirStat = await fs.stat(canaryMount.hostPath)
              canaryDirMode = canDirStat.mode & 0o777
              const files = await fs.readdir(canaryMount.hostPath).catch(async () => {
                // If directory is 0111, readdir fails with EACCES on POSIX. Temporarily chmod 0700 to inspect file
                await fs.chmod(canaryMount.hostPath, 0o700)
                const f = await fs.readdir(canaryMount.hostPath)
                await fs.chmod(canaryMount.hostPath, 0o711)
                return f
              })
              if (files && files[0]) {
                const canFileStat = await fs.stat(path.join(canaryMount.hostPath, files[0]))
                canaryFileMode = canFileStat.mode & 0o777
              }
            }
            const supervisorStdout = [
              HARNESS_RESULT_START,
              JSON.stringify({ status: 'reproduced', evidence: { proofType: 'canary' } }),
              HARNESS_RESULT_END,
            ].join('\n')
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-perm-check',
        finding: {
          findingId: 'f-perm-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'reproduced')
      assert.strictEqual(supervisorReadOnlyWorkspace, true)
      assert.ok(installUser === '10001:10001' || installUser === '10002:10002')

      if (process.platform !== 'win32') {
        // Sanitized workspace root has NO write permissions for owner, group, or other (mode 0555)
        assert.ok(installWorkspaceMode !== null)
        assert.strictEqual(installWorkspaceMode & 0o200, 0, 'No owner write')
        assert.strictEqual(installWorkspaceMode & 0o020, 0, 'No group write')
        assert.strictEqual(installWorkspaceMode & 0o002, 0, 'No other write')
        assert.strictEqual(installWorkspaceMode & 0o777, 0o555)
        // Dedicated node_modules directory IS writable by container UID 1000 (mode 0777)
        assert.strictEqual(nodeModulesMode, 0o777)
        assert.strictEqual(cacheMode, 0o777)
        assert.strictEqual(supervisorDirMode, 0o755)
        assert.strictEqual(supervisorScriptMode, 0o644)
        assert.strictEqual(canaryDirMode, 0o711)
        assert.strictEqual(canaryFileMode, 0o444)

        const restoredStat = await fs.stat(fixtureDir)
        assert.strictEqual(restoredStat.mode & 0o777, initialMode)
      }
    })

    it('18. fail-closed: stops execution before launching Docker when permission preparation fails', async () => {
      let dockerRunCalled = false
      const mockDocker = {
        unavailable: async () => null,
        run: async () => {
          dockerRunCalled = true
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const nonExistentWorkspace = path.join(tempDir, 'non-existent-workspace-path')
      const result = await runWorkerReproductionCheck({
        runId: 'run-fail-closed-perm',
        finding: {
          findingId: 'f-perm-fail',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: nonExistentWorkspace,
        docker: mockDocker,
      })

      assert.equal(result.status, 'execution_error')
      assert.equal(result.reproduced, false)
      assert.match(result.reason ?? '', /Failed to prepare reproduction workspace permissions/i)
      assert.strictEqual(dockerRunCalled, false)
    })

    it('19. root files immutability: package.json, package-lock.json and source files remain unchanged', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'immutability-check-repo-'))
      await fs.chmod(fixtureDir, 0o755)

      const serverCode = `
        import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);
      `
      const pkgJson = JSON.stringify(
        { name: 'immutable-app', version: '1.0.0', scripts: { start: 'node server.js' } },
        null,
        2,
      )
      const lockJson = JSON.stringify(
        {
          name: 'immutable-app',
          version: '1.0.0',
          lockfileVersion: 3,
          requires: true,
          packages: { '': { name: 'immutable-app', version: '1.0.0' } },
        },
        null,
        2,
      )

      await fs.writeFile(path.join(fixtureDir, 'server.js'), serverCode, 'utf8')
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>', 'utf8')
      await fs.writeFile(path.join(fixtureDir, 'package.json'), pkgJson, 'utf8')
      await fs.writeFile(path.join(fixtureDir, 'package-lock.json'), lockJson, 'utf8')

      const supervisorStdout = [
        HARNESS_RESULT_START,
        JSON.stringify({ status: 'reproduced', evidence: { proofType: 'canary' } }),
        HARNESS_RESULT_END,
      ].join('\n')

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (opts.networkContainer) {
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 50,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-immutable-test',
        finding: {
          findingId: 'f-immutable-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.equal(result.status, 'reproduced')

      // Verify files remain byte-identical
      const afterServer = await fs.readFile(path.join(fixtureDir, 'server.js'), 'utf8')
      const afterPkg = await fs.readFile(path.join(fixtureDir, 'package.json'), 'utf8')
      const afterLock = await fs.readFile(path.join(fixtureDir, 'package-lock.json'), 'utf8')

      assert.strictEqual(afterServer, serverCode)
      assert.strictEqual(afterPkg, pkgJson)
      assert.strictEqual(afterLock, lockJson)

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
    })

    it('20. rejects node_modules when it is a symbolic link to an external directory', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'symlink-repo-'))
      const externalDir = await fs.mkdtemp(path.join(tempDir, 'external-dir-'))
      const initialExternalMode = (await fs.stat(externalDir)).mode & 0o777

      await fs.symlink(
        externalDir,
        path.join(fixtureDir, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      let dockerRunCalled = false
      const mockDocker = {
        unavailable: async () => null,
        run: async () => {
          dockerRunCalled = true
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-symlink-test',
        finding: {
          findingId: 'f-symlink-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.strictEqual(result.status, 'execution_error')
      assert.strictEqual(result.reproduced, false)
      assert.match(result.reason ?? '', /symbolic link/i)
      assert.strictEqual(dockerRunCalled, false)

      // Ensure symlink target external directory was NOT modified or chmod'd to 0777
      const afterExternalMode = (await fs.stat(externalDir)).mode & 0o777
      assert.strictEqual(afterExternalMode, initialExternalMode)

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(externalDir, { recursive: true, force: true }).catch(() => {})
    })

    it('21. rejects node_modules when it is an unexpected filesystem object (regular file)', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'file-object-repo-'))
      await fs.writeFile(path.join(fixtureDir, 'node_modules'), 'not a directory')
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      let dockerRunCalled = false
      const mockDocker = {
        unavailable: async () => null,
        run: async () => {
          dockerRunCalled = true
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-file-object-test',
        finding: {
          findingId: 'f-file-object-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.strictEqual(result.status, 'execution_error')
      assert.strictEqual(result.reproduced, false)
      assert.match(result.reason ?? '', /not a directory/i)
      assert.strictEqual(dockerRunCalled, false)

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
    })

    it('22. preserves and restores permissions when an existing legitimate node_modules directory is reused', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'existing-nm-repo-'))
      const nmDir = path.join(fixtureDir, 'node_modules')
      await fs.mkdir(nmDir, { recursive: true })
      const initialNmMode = 0o750
      await fs.chmod(nmDir, initialNmMode)

      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      let tempNmModeDuringInstall: number | null = null
      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (!opts.networkContainer && !opts.detached) {
            tempNmModeDuringInstall = (await fs.stat(nmDir)).mode & 0o777
            return {
              success: true,
              exitCode: 0,
              stdout: '',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.detached) {
            return {
              success: true,
              exitCode: 0,
              stdout: 'app-c1',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.networkContainer) {
            const supervisorStdout = [
              HARNESS_RESULT_START,
              JSON.stringify({ status: 'reproduced', evidence: { proofType: 'canary' } }),
              HARNESS_RESULT_END,
            ].join('\n')
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-existing-nm-test',
        finding: {
          findingId: 'f-existing-nm-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.strictEqual(result.status, 'reproduced')
      if (process.platform !== 'win32') {
        assert.strictEqual(tempNmModeDuringInstall, 0o777)
        const restoredNmStat = await fs.stat(nmDir)
        assert.strictEqual(restoredNmStat.mode & 0o777, initialNmMode)
      }

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
    })

    it('23. safely removes newly created node_modules directory on persistent workspace after reproduction', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'new-nm-repo-'))
      const nmDir = path.join(fixtureDir, 'node_modules')
      // Ensure node_modules does NOT exist initially
      await assert.rejects(fs.stat(nmDir))

      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      let nmExistedDuringInstall = false
      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (!opts.networkContainer && !opts.detached) {
            nmExistedDuringInstall = await fs
              .stat(nmDir)
              .then(() => true)
              .catch(() => false)
            return {
              success: true,
              exitCode: 0,
              stdout: '',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.detached) {
            return {
              success: true,
              exitCode: 0,
              stdout: 'app-c1',
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          if (opts.networkContainer) {
            const supervisorStdout = [
              HARNESS_RESULT_START,
              JSON.stringify({ status: 'reproduced', evidence: { proofType: 'canary' } }),
              HARNESS_RESULT_END,
            ].join('\n')
            return {
              success: true,
              exitCode: 0,
              stdout: supervisorStdout,
              stderr: '',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-new-nm-test',
        finding: {
          findingId: 'f-new-nm-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.strictEqual(result.status, 'reproduced')
      assert.strictEqual(nmExistedDuringInstall, true)
      // Verify node_modules was cleanly removed in finally block
      await assert.rejects(fs.stat(nmDir))

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
    })

    it('24. logs structured warning when permission restoration encounters an error in finally without throwing', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'restore-warn-repo-'))
      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      const loggedWarnings: Array<{ msg: string; meta?: Record<string, unknown> }> = []
      const logger = {
        debug: () => {},
        info: () => {},
        warn: (msg: string, meta?: Record<string, unknown>) => {
          if (meta !== undefined) {
            loggedWarnings.push({ msg, meta })
          } else {
            loggedWarnings.push({ msg })
          }
        },
        error: () => {},
      }

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (!opts.networkContainer && !opts.detached) {
            // Restore directory write permissions so recursive removal succeeds on Linux.
            await fs.chmod(fixtureDir, 0o700)
            await fs.rm(fixtureDir, { recursive: true, force: true })
            return {
              success: false,
              exitCode: 1,
              stdout: '',
              stderr: 'Simulated install failure',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-restore-warn-test',
        finding: {
          findingId: 'f-restore-warn-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
        logger,
      })

      assert.strictEqual(result.status, 'execution_error')
      // Structured warning must have been logged without throwing in finally
      assert.ok(loggedWarnings.length > 0)
      assert.ok(
        loggedWarnings.some(
          (w) =>
            w.msg.includes('Failed to restore workspace permissions') ||
            w.msg.includes('Failed to remove newly created node_modules'),
        ),
      )
    })

    it('25. sanitizes workspace root to mode 0555 across all initial modes [0700, 0755, 0775, 0777] and restores original mode', async () => {
      const testModes = [0o700, 0o755, 0o775, 0o777]

      for (const initialMode of testModes) {
        const fixtureDir = await fs.mkdtemp(
          path.join(tempDir, `mode-test-${initialMode.toString(8)}-`),
        )
        await fs.chmod(fixtureDir, initialMode)

        await fs.writeFile(
          path.join(fixtureDir, 'package.json'),
          JSON.stringify({ scripts: { start: 'node server.js' } }),
        )
        await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
        await fs.writeFile(
          path.join(fixtureDir, 'server.js'),
          `import express from 'express';
          import fs from 'node:fs';
          const app = express();
          app.get('/download', (req, res) => {
            fs.readFile(req.query.file, () => res.send('ok'));
          });
          app.listen(3000);`,
        )

        let stage1WorkspaceMode: number | null = null
        let stage1NodeModulesMode: number | null = null

        const mockDocker = {
          unavailable: async () => null,
          run: async (opts: SandboxExecutionOptions) => {
            if (!opts.networkContainer && !opts.detached) {
              const wsStat = await fs.stat(opts.workspacePath)
              stage1WorkspaceMode = wsStat.mode & 0o777
              const nmStat = await fs.stat(path.join(opts.workspacePath, 'node_modules'))
              stage1NodeModulesMode = nmStat.mode & 0o777
              return {
                success: true,
                exitCode: 0,
                stdout: '',
                stderr: '',
                timedOut: false,
                durationMs: 50,
                reason: 'COMPLETED' as const,
              }
            }
            if (opts.detached) {
              return {
                success: true,
                exitCode: 0,
                stdout: 'app-c1',
                stderr: '',
                timedOut: false,
                durationMs: 50,
                reason: 'COMPLETED' as const,
              }
            }
            if (opts.networkContainer) {
              const supervisorStdout = [
                HARNESS_RESULT_START,
                JSON.stringify({ status: 'reproduced', evidence: { proofType: 'canary' } }),
                HARNESS_RESULT_END,
              ].join('\n')
              return {
                success: true,
                exitCode: 0,
                stdout: supervisorStdout,
                stderr: '',
                timedOut: false,
                durationMs: 50,
                reason: 'COMPLETED' as const,
              }
            }
            return {
              success: true,
              exitCode: 0,
              stdout: '',
              stderr: '',
              timedOut: false,
              durationMs: 0,
              reason: 'COMPLETED' as const,
            }
          },
          removeRunContainers: async () => {},
        }

        const result = await runWorkerReproductionCheck({
          runId: `run-mode-${initialMode.toString(8)}`,
          finding: {
            findingId: `f-mode-${initialMode.toString(8)}`,
            affectedFile: 'server.js',
            targetSha: TARGET_SHA,
          },
          workspacePath: fixtureDir,
          docker: mockDocker,
        })

        assert.strictEqual(result.status, 'reproduced')

        if (process.platform !== 'win32') {
          // Verify Stage 1 has NO write bits for owner, group, or other
          assert.ok(stage1WorkspaceMode !== null)
          assert.strictEqual(
            stage1WorkspaceMode & 0o200,
            0,
            `Initial mode ${initialMode.toString(8)}: owner write must be cleared`,
          )
          assert.strictEqual(
            stage1WorkspaceMode & 0o020,
            0,
            `Initial mode ${initialMode.toString(8)}: group write must be cleared`,
          )
          assert.strictEqual(
            stage1WorkspaceMode & 0o002,
            0,
            `Initial mode ${initialMode.toString(8)}: other write must be cleared`,
          )
          assert.strictEqual(
            stage1WorkspaceMode & 0o777,
            0o555,
            `Initial mode ${initialMode.toString(8)}: effective mode must be exactly 0555`,
          )

          // Verify node_modules was writable during Stage 1
          assert.strictEqual(stage1NodeModulesMode, 0o777)

          // Verify original workspace mode was restored after completion
          const afterStat = await fs.stat(fixtureDir)
          assert.strictEqual(
            afterStat.mode & 0o777,
            initialMode,
            `Initial mode ${initialMode.toString(8)} must be restored`,
          )
        }

        await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
      }
    })

    it('26. verifies unprivileged non-owner container UID selection across host owner UIDs [1000, 1001, 10001, 10002] and group bypass elimination', () => {
      const testOwnerUids = [1000, 1001, 10001, 10002]

      for (const ownerUid of testOwnerUids) {
        const userStr = selectNonOwnerUser(ownerUid)
        const parts = userStr.split(':')
        const containerUid = Number(parts[0])
        const containerGid = Number(parts[1])

        // Strict invariant: Container UID must never match host workspace owner UID
        assert.notStrictEqual(
          containerUid,
          ownerUid,
          `Container UID (${containerUid}) must not match host owner UID (${ownerUid})`,
        )
        // Must be unprivileged non-root
        assert.ok(
          containerUid >= 10000,
          `Container UID must be an unprivileged UID: ${containerUid}`,
        )
        assert.ok(
          containerGid >= 10000,
          `Container GID must be an unprivileged GID: ${containerGid}`,
        )
      }

      // Default when owner UID is unknown (e.g. non-numeric or undefined)
      const defaultUser = selectNonOwnerUser(undefined)
      assert.strictEqual(defaultUser, '10001:10001')

      // Group bypass verification:
      // Even if original workspace mode had group write (e.g. 0775 or 0777),
      // the calculation (origMode & ~0o222) | 0o555 guarantees group write (0o020) is 0
      for (const m of [0o770, 0o775, 0o777]) {
        const sanitized = (m & ~0o222) | 0o555
        assert.strictEqual(
          sanitized & 0o020,
          0,
          `Group write bit must be 0 for original mode ${m.toString(8)}`,
        )
      }
    })

    it('27. restores original workspace permissions even when dependency installation fails', async () => {
      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'fail-restore-mode-'))
      const initialMode = 0o775
      await fs.chmod(fixtureDir, initialMode)

      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await fs.writeFile(path.join(fixtureDir, 'index.html'), '<html>ok</html>')
      await fs.writeFile(
        path.join(fixtureDir, 'server.js'),
        `import express from 'express';
        import fs from 'node:fs';
        const app = express();
        app.get('/download', (req, res) => {
          fs.readFile(req.query.file, () => res.send('ok'));
        });
        app.listen(3000);`,
      )

      const mockDocker = {
        unavailable: async () => null,
        run: async (opts: SandboxExecutionOptions) => {
          if (!opts.networkContainer && !opts.detached) {
            // Stage 1 install fails
            return {
              success: false,
              exitCode: 1,
              stdout: '',
              stderr: 'Simulated npm ci failure',
              timedOut: false,
              durationMs: 50,
              reason: 'COMPLETED' as const,
            }
          }
          return {
            success: true,
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            durationMs: 0,
            reason: 'COMPLETED' as const,
          }
        },
        removeRunContainers: async () => {},
      }

      const result = await runWorkerReproductionCheck({
        runId: 'run-fail-restore-test',
        finding: {
          findingId: 'f-fail-restore-1',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: mockDocker,
      })

      assert.strictEqual(result.status, 'execution_error')
      if (process.platform !== 'win32') {
        const restoredStat = await fs.stat(fixtureDir)
        assert.strictEqual(restoredStat.mode & 0o777, initialMode)
      }

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
    })
  })

  describe('Step C.4: Real Docker Engine Live Integration Tests', () => {
    const TARGET_SHA = '1234567890abcdef1234567890abcdef12345678'
    let liveDocker: DockerSandbox
    let isDockerAvailable = false
    let unavailableReason = 'Docker availability check pending'
    const linuxHost = process.platform === 'linux'

    before(async () => {
      // Ensure Docker Desktop CLI is discoverable on Windows host if installed
      if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
        const winDockerPath = path.join(
          process.env.LOCALAPPDATA,
          'Programs',
          'DockerDesktop',
          'resources',
          'bin',
        )
        if (fsSync.existsSync(winDockerPath) && !process.env.PATH?.includes(winDockerPath)) {
          process.env.PATH = `${winDockerPath}${path.delimiter}${process.env.PATH ?? ''}`
        }
      }
      liveDocker = new DockerSandbox({
        daemonWaitMs: process.env.ADAMANT_REQUIRE_DOCKER === '1' ? 15_000 : 0,
      })
      const unavail = await liveDocker.unavailable()
      if (!unavail) {
        isDockerAvailable = true
        unavailableReason = ''
      } else {
        unavailableReason = unavail
      }
    })

    it('1. live Docker: validates repro-supervisor.mjs syntax inside Linux container', async (t) => {
      if (!isDockerAvailable) {
        t.skip(`Docker is unavailable: ${unavailableReason}`)
        return
      }

      const script = generateSupervisorScript(
        {
          method: 'GET',
          framework: 'express',
          path: '/download',
          paramType: 'query',
          paramName: 'file',
          port: 8080,
          docRoot: 'public',
          startCommand: 'npm start',
        },
        {
          canaryFileName: 'proof-syntax-check.txt',
          canaryRelativePayload: '../../adamant-canary/proof-syntax-check.txt',
          legitimateResource: 'index.html',
          canaryToken: 'canary-token-syntax-check',
        },
      )

      const liveSupDir = await fs.mkdtemp(path.join(tempDir, 'live-sup-syntax-'))
      await fs.chmod(liveSupDir, 0o755)
      const scriptFile = path.join(liveSupDir, 'repro-supervisor.mjs')
      await fs.writeFile(scriptFile, script, { mode: 0o644, encoding: 'utf8' })

      const runId = `live-syntax-${Date.now()}`
      const res = await liveDocker.run({
        runId,
        workspacePath: liveSupDir,
        command: 'node --check repro-supervisor.mjs',
        readOnlyWorkspace: true,
        timeoutMs: 15_000,
      })

      await liveDocker.removeRunContainers(runId).catch(() => {})
      await fs.rm(liveSupDir, { recursive: true, force: true }).catch(() => {})

      assert.equal(res.success, true, `Node --check in container failed: ${res.stderr}`)
      assert.equal(res.exitCode, 0)
    })

    it('2. live Docker: vulnerable fixture reproduces CWE-22 traversal and extracts canary token', async (t) => {
      if (!isDockerAvailable) {
        t.skip(`Docker is unavailable: ${unavailableReason}`)
        return
      }
      // Docker Desktop shares host files through its VM: it neither enforces host uids nor binds
      // an execute-only directory, so these checks only mean something on a Linux host, as in CI.
      if (!linuxHost) {
        t.skip('needs a Linux Docker host')
        return
      }

      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'live-vuln-fixture-'))
      await fs.chmod(fixtureDir, 0o755)
      const runId = `live-repro-vuln-${Date.now()}`

      const pkgJson = {
        name: 'live-vuln-app',
        version: '1.0.0',
        type: 'module',
        scripts: { start: 'node server.js' },
      }
      await fs.writeFile(path.join(fixtureDir, 'package.json'), JSON.stringify(pkgJson, null, 2))

      const lockJson = {
        name: 'live-vuln-app',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'live-vuln-app', version: '1.0.0' } },
      }
      await fs.writeFile(
        path.join(fixtureDir, 'package-lock.json'),
        JSON.stringify(lockJson, null, 2),
      )

      const serverCode = `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const routes = [];
const app = {
  get: (routePath, handler) => routes.push({ routePath, handler }),
  listen: (port, cb) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ROOT_OK');
        return;
      }
      for (const route of routes) {
        if (route.routePath === url.pathname) {
          const reqObj = { query: Object.fromEntries(url.searchParams.entries()) };
          const resObj = {
            send: (data) => {
              res.writeHead(res.statusCode || 200, { 'Content-Type': 'text/plain' });
              res.end(data);
            },
            status: (code) => {
              res.statusCode = code;
              return resObj;
            },
          };
          return route.handler(reqObj, resObj);
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });
    server.listen(port, '0.0.0.0', cb);
  },
};

app.get('/download', (req, res) => {
  const file = req.query.file;
  const fullPath = path.join(__dirname, 'public', file);
  fs.readFile(fullPath, 'utf8', (err, data) => {
    if (err) {
      res.status(404).send('Not Found');
      return;
    }
    res.send(data);
  });
});

app.listen(8080);
`
      await fs.writeFile(path.join(fixtureDir, 'server.js'), serverCode)
      await fs.mkdir(path.join(fixtureDir, 'public'), { recursive: true })
      await fs.writeFile(path.join(fixtureDir, 'public', 'index.html'), '<h1>Legitimate Page</h1>')

      let findingStatus: string | null = null
      const securityStore = {
        markFindingStatus: async (_id: string, status: 'open' | 'reproduced') => {
          findingStatus = status
        },
      }

      const result = await runWorkerReproductionCheck({
        runId,
        finding: {
          findingId: 'f-live-vuln',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: liveDocker,
        securityStore,
      })

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})

      assert.equal(result.status, 'reproduced')
      assert.equal(result.reproduced, true)
      assert.equal(result.evidence?.proofType, 'canary')
      assert.equal(result.evidence?.traversalStatus, 200)
      assert.equal(findingStatus, 'reproduced')
    })

    it('3. live Docker: patched fixture returns not_reproduced and leaves finding open', async (t) => {
      if (!isDockerAvailable) {
        t.skip(`Docker is unavailable: ${unavailableReason}`)
        return
      }
      // Docker Desktop shares host files through its VM: it neither enforces host uids nor binds
      // an execute-only directory, so these checks only mean something on a Linux host, as in CI.
      if (!linuxHost) {
        t.skip('needs a Linux Docker host')
        return
      }

      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'live-patched-fixture-'))
      await fs.chmod(fixtureDir, 0o755)
      const runId = `live-repro-patched-${Date.now()}`

      const pkgJson = {
        name: 'live-patched-app',
        version: '1.0.0',
        type: 'module',
        scripts: { start: 'node server.js' },
      }
      await fs.writeFile(path.join(fixtureDir, 'package.json'), JSON.stringify(pkgJson, null, 2))

      const lockJson = {
        name: 'live-patched-app',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'live-patched-app', version: '1.0.0' } },
      }
      await fs.writeFile(
        path.join(fixtureDir, 'package-lock.json'),
        JSON.stringify(lockJson, null, 2),
      )

      const serverCode = `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const routes = [];
const app = {
  get: (routePath, handler) => routes.push({ routePath, handler }),
  listen: (port, cb) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ROOT_OK');
        return;
      }
      for (const route of routes) {
        if (route.routePath === url.pathname) {
          const reqObj = { query: Object.fromEntries(url.searchParams.entries()) };
          const resObj = {
            send: (data) => {
              res.writeHead(res.statusCode || 200, { 'Content-Type': 'text/plain' });
              res.end(data);
            },
            status: (code) => {
              res.statusCode = code;
              return resObj;
            },
          };
          return route.handler(reqObj, resObj);
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });
    server.listen(port, '0.0.0.0', cb);
  },
};

app.get('/download', (req, res) => {
  const file = req.query.file;
  const fullPath = path.join(__dirname, 'public', file);
  if (file && file.includes('..')) {
    res.status(404).send('File Not Found');
    return;
  }
  fs.readFile(fullPath, 'utf8', (err, data) => {
    if (err) {
      res.status(404).send('Not Found');
      return;
    }
    res.send(data);
  });
});

app.listen(8080);
`
      await fs.writeFile(path.join(fixtureDir, 'server.js'), serverCode)
      await fs.mkdir(path.join(fixtureDir, 'public'), { recursive: true })
      await fs.writeFile(path.join(fixtureDir, 'public', 'index.html'), '<h1>Legitimate Page</h1>')

      let findingStatus: string | null = null
      const securityStore = {
        markFindingStatus: async (_id: string, status: 'open' | 'reproduced') => {
          findingStatus = status
        },
      }

      const result = await runWorkerReproductionCheck({
        runId,
        finding: {
          findingId: 'f-live-patched',
          affectedFile: 'server.js',
          targetSha: TARGET_SHA,
        },
        workspacePath: fixtureDir,
        docker: liveDocker,
        securityStore,
      })

      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})

      assert.equal(result.status, 'not_reproduced')
      assert.equal(result.reproduced, false)
      assert.equal(result.evidence?.canaryStatus, 404)
      assert.equal(findingStatus, 'open')
    })

    it('4. live Docker: validates container UID 1000 cannot delete package.json or create root symlinks under Option E', async (t) => {
      if (!isDockerAvailable) {
        t.skip(`Docker is unavailable: ${unavailableReason}`)
        return
      }
      // Docker Desktop shares host files through its VM: it neither enforces host uids nor binds
      // an execute-only directory, so these checks only mean something on a Linux host, as in CI.
      if (!linuxHost) {
        t.skip('needs a Linux Docker host')
        return
      }

      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'live-sec-test-'))
      await fs.chmod(fixtureDir, 0o755)
      const runId = `live-sec-check-${Date.now()}`

      await fs.writeFile(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'sec-app', version: '1.0.0' }),
      )
      const nmDir = path.join(fixtureDir, 'node_modules')
      await fs.mkdir(nmDir, { recursive: true })
      await fs.chmod(nmDir, 0o777)

      // Test 1: Container UID 1000 attempts to unlink package.json
      const unlinkRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        command: 'rm package.json',
        timeoutMs: 15_000,
      })

      // Test 2: Container UID 1000 attempts to create a root symlink
      const symlinkRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        command: 'ln -s /etc/passwd passwd_link',
        timeoutMs: 15_000,
      })

      // Test 3: Container UID 1000 CAN write inside node_modules
      const nmWriteRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        command: 'touch node_modules/installed_package.txt',
        timeoutMs: 15_000,
      })

      await liveDocker.removeRunContainers(runId).catch(() => {})
      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})

      // In Linux environment, unlink and symlink must fail with EACCES/Permission denied
      if (process.platform !== 'win32') {
        assert.equal(unlinkRes.success, false)
        assert.match(unlinkRes.stderr, /Permission denied|Operation not permitted/i)
        assert.equal(symlinkRes.success, false)
        assert.match(symlinkRes.stderr, /Permission denied|Operation not permitted/i)
      }
      // Writing inside node_modules must always succeed
      assert.equal(nmWriteRes.success, true)
    })

    it('5. live Docker: validates unprivileged non-owner UID 10001 isolation and dependency installation', async (t) => {
      if (!isDockerAvailable) {
        t.skip(`Docker is unavailable: ${unavailableReason}`)
        return
      }

      const fixtureDir = await fs.mkdtemp(path.join(tempDir, 'live-uid10001-test-'))
      const cacheDir = await fs.mkdtemp(path.join(tempDir, 'live-uid10001-cache-'))
      await fs.chmod(cacheDir, 0o777)
      const runId = `live-uid10001-check-${Date.now()}`

      const pkgJson = {
        name: 'uid10001-app',
        version: '1.0.0',
        dependencies: { ms: '^2.1.3' },
      }
      await fs.writeFile(path.join(fixtureDir, 'package.json'), JSON.stringify(pkgJson, null, 2))

      const lockJson = {
        name: 'uid10001-app',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': { name: 'uid10001-app', version: '1.0.0', dependencies: { ms: '^2.1.3' } },
          'node_modules/ms': {
            version: '2.1.3',
            resolved: 'https://registry.npmjs.org/ms/-/ms-2.1.3.tgz',
            integrity:
              'sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==',
          },
        },
      }
      await fs.writeFile(
        path.join(fixtureDir, 'package-lock.json'),
        JSON.stringify(lockJson, null, 2),
      )

      const nmDir = path.join(fixtureDir, 'node_modules')
      await fs.mkdir(nmDir, { recursive: true })
      await fs.chmod(nmDir, 0o777)

      // Sanitize workspace root to 0555 (owner, group, other write bits cleared)
      await fs.chmod(fixtureDir, 0o555)

      // Test 1: Container UID 10001 installs dependencies via npm ci
      const installRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        // As in runWorkerReproductionCheck: without a permissive umask, npm's 0755 directories
        // belong to uid 10001 and the host cannot empty them when the suite cleans up.
        command: 'umask 0000 && npm ci --ignore-scripts --no-audit --no-fund',
        user: '10001:10001',
        env: { HOME: '/tmp' },
        network: 'bridge',
        cacheDir,
        timeoutMs: 60_000,
      })

      assert.strictEqual(installRes.success, true, `npm ci failed: ${installRes.stderr}`)
      assert.strictEqual(installRes.exitCode, 0)

      // Test 2: Container UID 10001 attempts chmod on workspace root
      const chmodRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        command: 'chmod 0777 /workspace',
        user: '10001:10001',
        env: { HOME: '/tmp' },
        timeoutMs: 15_000,
      })

      // Test 3: Container UID 10001 attempts unlink on package.json
      const unlinkRes = await liveDocker.run({
        runId,
        workspacePath: fixtureDir,
        command: 'rm /workspace/package.json',
        user: '10001:10001',
        env: { HOME: '/tmp' },
        timeoutMs: 15_000,
      })

      await liveDocker.removeRunContainers(runId).catch(() => {})
      await fs.chmod(fixtureDir, 0o700).catch(() => {})
      await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {})

      // In Linux environment, non-owner UID 10001 must receive Permission denied / Operation not permitted
      if (process.platform !== 'win32') {
        assert.strictEqual(chmodRes.success, false)
        assert.match(chmodRes.stderr, /Operation not permitted|Permission denied/i)
        assert.strictEqual(unlinkRes.success, false)
        assert.match(unlinkRes.stderr, /Permission denied|Operation not permitted/i)
      }
    })
  })
})
