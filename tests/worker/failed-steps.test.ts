import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commandsForFailedSteps,
  loadFailedChecks,
  NO_FAILED_CHECKS,
} from '../../server/worker/failed-steps.ts'

const PATH = '.github/workflows/ci.yml'

const failed = (step: string, job = 'build') => ({ workflowPath: PATH, job, step })
const reading = (source: string | null) => async () => source

const CI = `
env:
  TOKEN: \${{ secrets.TOKEN }}
jobs:
  build:
    steps:
      - uses: actions/checkout@v4
      - name: Lint
        run: npm run lint
      - run: |
          npx tsc --noEmit
          npm run build
      - name: Package
        working-directory: web
        run: npm run package
      - name: Publish
        run: ./publish --token "$TOKEN"
      - name: Secret on the step
        env:
          KEY: \${{ secrets.KEY }}
        run: ./deploy
      - name: Expression
        run: echo \${{ github.sha }}
      - name: Windows
        shell: pwsh
        run: Get-Date
      - name: Moves away
        working-directory: ../other
        run: npm test
      - name: Install
        run: |
          corepack enable
          pnpm install --frozen-lockfile
      - name: Action
        uses: acme/check@v1
  matrix:
    name: Test on node
    strategy:
      matrix:
        node: [20, 22]
    defaults:
      run:
        shell: sh
        working-directory: packages/core
    steps:
      - name: Unit
        run: npm run unit
`

describe('commands for the failed CI steps', () => {
  it('runs a named step the way GitHub does', async () => {
    assert.deepEqual(await commandsForFailedSteps([failed('Lint')], reading(CI)), {
      commands: [{ script: 'npm run lint', command: "bash -e -c 'npm run lint'", workdir: '.' }],
      blocked: [],
      installFailed: false,
    })
  })

  it('finds an unnamed step by the first line of its script', async () => {
    const checks = await commandsForFailedSteps([failed('Run npx tsc --noEmit')], reading(CI))
    assert.equal(checks.commands[0]?.script, 'npx tsc --noEmit\nnpm run build')
  })

  it('finds an unnamed step when GitHub cut its name short', async () => {
    const checks = await commandsForFailedSteps([failed('Run npx tsc')], reading(CI))
    assert.equal(checks.commands.length, 1)
  })

  it('keeps the folder the step runs in', async () => {
    const checks = await commandsForFailedSteps([failed('Package')], reading(CI))
    assert.equal(checks.commands[0]?.workdir, 'web')
  })

  it('takes the shell and folder from the job defaults, for any matrix entry', async () => {
    const checks = await commandsForFailedSteps(
      [failed('Unit', 'Test on node (20)'), failed('Unit', 'Test on node (22)')],
      reading(CI),
    )
    assert.deepEqual(checks.commands, [
      { script: 'npm run unit', command: "sh -e -c 'npm run unit'", workdir: 'packages/core' },
    ])
  })

  it('quotes a script holding single quotes', async () => {
    const source = `jobs:\n  a:\n    steps:\n      - name: Q\n        run: echo 'hi'\n`
    const checks = await commandsForFailedSteps([failed('Q', 'a')], reading(source))
    assert.equal(checks.commands[0]?.command, `bash -e -c 'echo '\\''hi'\\'''`)
  })

  it('reports an install step apart from the commands', async () => {
    assert.deepEqual(await commandsForFailedSteps([failed('Install')], reading(CI)), {
      commands: [],
      blocked: [],
      installFailed: true,
    })
  })

  for (const [step, reason] of [
    ['Action', /runs the action acme\/check@v1/],
    ['Publish', /needs CI secrets/],
    ['Secret on the step', /needs CI secrets/],
    ['Expression', /depends on GitHub expressions/],
    ['Windows', /runs under pwsh/],
    ['Moves away', /folder the sandbox cannot resolve/],
    ['Nothing by this name', /could not be found/],
  ] as const) {
    it(`blocks "${step}"`, async () => {
      const checks = await commandsForFailedSteps([failed(step)], reading(CI))
      assert.deepEqual(checks.commands, [])
      assert.match(checks.blocked[0] ?? '', reason)
    })
  }

  it('blocks a step whose workflow is missing or is not YAML', async () => {
    for (const source of [null, 'jobs: [unclosed']) {
      const checks = await commandsForFailedSteps([failed('Lint')], reading(source))
      assert.match(checks.blocked[0] ?? '', /could not read \.github\/workflows\/ci\.yml/)
    }
  })

  it('treats a run with no failed steps as nothing to check', async () => {
    assert.deepEqual(await commandsForFailedSteps([], reading(CI)), NO_FAILED_CHECKS)
  })

  it('turns a failed lookup into a blocked step instead of throwing', async () => {
    const checks = await loadFailedChecks(async () => {
      throw new Error('GitHub GET failed: 502')
    }, reading(CI))
    assert.deepEqual(checks.commands, [])
    assert.match(checks.blocked[0] ?? '', /Could not read which CI step failed: .*502/)
    assert.equal(checks.unreadable, true, 'a GitHub error is not an unfixable step')
  })

  it('spots a deploy when a job declares an environment', async () => {
    const yaml = `
jobs:
  prod_deploy:
    environment: production
    steps:
      - name: Build
        run: npm run build
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'prod_deploy', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, true)
    assert.equal(checks.environment, 'production')
  })

  it('spots a deploy when an environment is an object with a name', async () => {
    const yaml = `
jobs:
  staging_deploy:
    environment:
      name: staging
      url: https://staging.example.com
    steps:
      - name: Build
        run: npm run build
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'staging_deploy', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, true)
    assert.equal(checks.environment, 'staging')
  })

  it('spots a deploy when workflow file path or name contains deploy, release or publish', async () => {
    const unnamed = `
jobs:
  run:
    steps:
      - name: Build
        run: npm run build
`
    const checksFromPath = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/deploy.yml', job: 'run', step: 'Build' }],
      reading(unnamed),
    )
    assert.equal(checksFromPath.isDeploy, true)
    assert.deepEqual(checksFromPath.deployWorkflow, {
      path: '.github/workflows/deploy.yml',
      name: null,
    })

    const yaml = `name: Production Release\n${unnamed}`

    const checksFromName = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/pipeline.yml', job: 'run', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(checksFromName.isDeploy, true)
  })

  it('spots a workflow named cd and ignores codec', async () => {
    const yaml = `
jobs:
  run:
    steps:
      - name: Build
        run: npm run build
`
    const cd = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/cd.yml', job: 'run', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(cd.isDeploy, true)
    const named = await commandsForFailedSteps(
      [
        {
          workflowPath: '.github/workflows/pipeline.yml',
          workflowName: 'cd-web',
          job: 'run',
          step: 'Build',
        },
      ],
      reading(yaml),
    )
    assert.equal(named.isDeploy, true)
    const codec = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/codec.yml', job: 'run', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(codec.isDeploy, undefined)
  })

  it('does not take prerelease or unpublished for a deploy', async () => {
    const yaml = `
name: Prerelease checks
jobs:
  run:
    steps:
      - name: Build
        run: npm run build
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/unpublished-deps.yml', job: 'run', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.deployWorkflow, undefined)
  })

  it('ignores an environment that only scopes CI secrets', async () => {
    const yaml = `
jobs:
  unit:
    environment: test
    steps:
      - name: Test
        run: npm test
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'unit', step: 'Test' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
  })

  it("does not lend a sibling deploy job's environment to a failed job it cannot name", async () => {
    const yaml = `
jobs:
  unit:
    name: \${{ matrix.os }} tests
    steps:
      - name: Test
        run: npm test
  ship:
    environment: production
    steps:
      - name: Upload
        run: ./upload.sh
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'ubuntu tests', step: 'Test' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
  })

  it('does not treat a shorter job as the matrix title of a different job', async () => {
    const yaml = `
jobs:
  test:
    environment: production
    steps:
      - name: Unit
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./deploy.sh
  suite:
    name: test (unit)
    steps:
      - name: Unit
        run: npm test
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'test (unit)', step: 'Unit' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm test')
  })

  it('keeps a sibling deploy step off a test whose job name is an expression', async () => {
    const yaml = `
jobs:
  ship:
    environment: production
    steps:
      - name: Test
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./upload.sh
  unit:
    name: \${{ matrix.os }} tests
    steps:
      - name: Test
        run: npm test
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'ubuntu tests', step: 'Test' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm test')
  })

  it("uses the failed job's own environment when its name is an expression", async () => {
    const yaml = `
jobs:
  unit:
    name: \${{ matrix.os }} tests
    environment: staging
    steps:
      - name: Test
        run: npm test
  ship:
    environment: production
    steps:
      - name: Upload
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./upload.sh
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'ubuntu tests', step: 'Test' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, true)
    assert.equal(checks.environment, 'staging')
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm test')
  })

  it('does not take a sibling environment when two expression names match the title', async () => {
    const yaml = `
jobs:
  unit:
    name: \${{ matrix.os }} tests
    steps:
      - name: Test
        run: npm test
  ship:
    name: \${{ matrix.region }} tests
    environment: production
    steps:
      - name: Test
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./deploy.sh
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'ubuntu tests', step: 'Test' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm test')
  })

  it('spots a deploy whose job name is only an expression', async () => {
    const yaml = `
jobs:
  release:
    name: \${{ inputs.target }}
    environment: production
    steps:
      - name: Build
        run: npm run build
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'production', step: 'Build' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, true)
    assert.equal(checks.environment, 'production')
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm run build')
  })

  it('repairs a build in a deploy job whose name is an expression and blocks its ship step', async () => {
    const yaml = `
jobs:
  release:
    name: Deploy \${{ matrix.site }}
    environment: production
    steps:
      - name: Build
        run: npm run build
      - name: Ship
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./ship.sh
`
    const read = reading(yaml)
    const build = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'Deploy web', step: 'Build' }],
      read,
    )
    assert.equal(build.isDeploy, true)
    assert.equal(build.environment, 'production')
    assert.deepEqual(build.blocked, [])
    assert.equal(build.commands[0]?.script, 'npm run build')
    assert.deepEqual(build.deployWorkflow, {
      path: '.github/workflows/ci.yml',
      name: null,
    })

    const ship = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'Deploy web', step: 'Ship' }],
      read,
    )
    assert.equal(ship.isDeploy, true)
    assert.equal(ship.environment, 'production')
    assert.deepEqual(ship.commands, [])
    assert.match(ship.blocked[0] ?? '', /needs CI secrets/)
  })

  it('does not let a nameless expression job steal a matrix test', async () => {
    const yaml = `
jobs:
  build:
    name: Test on node
    strategy:
      matrix:
        node: [20]
    steps:
      - name: Unit
        run: npm run unit
  other:
    name: \${{ matrix.os }}
    environment: production
    steps:
      - name: Unit
        env:
          TOKEN: \${{ secrets.TOKEN }}
        run: ./deploy.sh
`
    const checks = await commandsForFailedSteps(
      [{ workflowPath: '.github/workflows/ci.yml', job: 'Test on node (20)', step: 'Unit' }],
      reading(yaml),
    )
    assert.equal(checks.isDeploy, undefined)
    assert.equal(checks.environment, undefined)
    assert.deepEqual(checks.blocked, [])
    assert.equal(checks.commands[0]?.script, 'npm run unit')
  })
})
