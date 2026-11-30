/**
 * M3-3 Phase C — Step C.2: Route Contract Extractor & Probe Harness Generator
 *
 * Implements:
 * 1. `RouteContract` interface.
 * 2. `extractRouteContract()`: Statically extracts deterministic GET route contracts
 *    from Express, Fastify, and Hono source files with verified data flow to
 *    vulnerable filesystem sinks.
 * 3. `generateReproHarness()`: Generates self-contained CommonJS in-container probe
 *    harness source code implementing differential baseline comparison, legitimate
 *    probing, canary verification, and secondary /etc/passwd detection.
 *
 * Security constraints:
 * - Read-only repository source analysis with safe canonical realpath containment.
 * - No host execution of repository application code.
 * - Fails closed (`null`) on dynamic routes, unsupported methods, imported prefixes,
 *   unconnected helpers, ambiguous data flow, reassigned variables, or missing start scripts.
 * - Canary secret token is never sent in request URLs or headers.
 * - Continuous log stream draining in harness prevents OS pipe buffer deadlock.
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import * as crypto from 'node:crypto'
import ts from 'typescript'
import { lexicallyInside } from './oracle.ts'
import { DockerSandbox } from '../sandbox/docker-sandbox.ts'
import { GitWorkspace, type ExecGit } from '../worker/git.ts'
import { redactText } from '../shared/redact.ts'

// ---------------------------------------------------------------------------
// Constants & Interfaces
// ---------------------------------------------------------------------------

export const HARNESS_RESULT_START = '__ADAMANT_REPRO_RESULT_START__'
export const HARNESS_RESULT_END = '__ADAMANT_REPRO_RESULT_END__'
/**
 * Host mode for the canary directory. Non-owners are execute-only (0o1 = traverse by exact
 * name, no listing), which is what the container user sees. The owner keeps full access:
 * a plain 0o111 breaks Docker Desktop, whose file-sharing proxy runs as the host user and
 * fails with "stat ...: permission denied" when creating the bind mount.
 */
export const CANARY_DIR_MODE = 0o711
export const CONTAINER_CANARY_PATH = '/adamant-canary/proof.txt'
export const DEFAULT_CONTAINER_PORT = 3000

export interface RouteContract {
  /** HTTP method: strictly 'GET' supported for automated Phase C reproduction */
  readonly method: 'GET'
  /** Detected framework */
  readonly framework: 'express' | 'fastify' | 'hono'
  /** Exact route path literal, e.g. '/download' or '/api/files/:filename' */
  readonly path: string
  /** Parameter extraction mechanism */
  readonly paramType: 'query' | 'path'
  /** Parameter name bound to the vulnerable filesystem operation */
  readonly paramName: string
  /** Detected port or default 3000 */
  readonly port: number
  /** Expected application document root relative to workspace */
  readonly docRoot?: string
  /** Start script command from package.json */
  readonly startCommand: string
}

// ---------------------------------------------------------------------------
// Route Contract Extractor
// ---------------------------------------------------------------------------

interface ExtractedRoute {
  method: 'GET'
  framework: 'express' | 'fastify' | 'hono'
  path: string
  paramType: 'query' | 'path'
  paramName: string
  docRoot?: string
}

/**
 * Statically analyzes a target source file to extract a deterministic RouteContract.
 * Returns `null` if the route, parameter, or vulnerable operation cannot be
 * established with certainty.
 */
export async function extractRouteContract(
  affectedFile: string,
  affectedLine: number | undefined,
  workspaceRoot: string,
): Promise<RouteContract | null> {
  const resolvedWorkspace = path.resolve(workspaceRoot)
  const resolvedFile = path.resolve(resolvedWorkspace, affectedFile)

  // Fail-closed canonical containment: canonicalize workspace and source file
  let realWorkspace: string
  let realFile: string
  try {
    realWorkspace = await fs.realpath(resolvedWorkspace)
    realFile = await fs.realpath(resolvedFile)
  } catch {
    // Return null on ANY canonicalization failure (ENOENT, ELOOP, EACCES, etc.)
    return null
  }

  // Verify the canonical source path is strictly inside the canonical workspace root
  if (!lexicallyInside(realWorkspace, realFile)) {
    return null
  }

  // Safe file reading from canonical path with handle check to prevent symlink replacement TOCTOU
  let sourceText: string
  try {
    const handle = await fs.open(realFile, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) {
        return null
      }
      sourceText = await handle.readFile({ encoding: 'utf8' })
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }

  // Verify and resolve startCommand from package.json
  const startCommand = await resolveStartCommand(realWorkspace)
  if (!startCommand) {
    return null
  }

  // Parse source into AST
  const sourceFile = ts.createSourceFile(
    affectedFile,
    sourceText,
    ts.ScriptTarget.Latest,
    true, // setParentNodes
  )

  // Extract route matching affectedLine
  const extracted = findRouteContractInAst(sourceFile, affectedLine)
  if (!extracted) {
    return null
  }

  // Framework-specific path parameter safety:
  // Path parameter traversal with %2F is only supported for Express because Express decodes %2F
  // via decodeURIComponent. Fastify and Hono do not decode %2F in path parameters by default.
  if (extracted.paramType === 'path' && extracted.framework !== 'express') {
    return null
  }

  // Detect port from source or package
  const port = extractPort(sourceFile) ?? DEFAULT_CONTAINER_PORT

  return {
    method: 'GET',
    framework: extracted.framework,
    path: extracted.path,
    paramType: extracted.paramType,
    paramName: extracted.paramName,
    port,
    ...(extracted.docRoot ? { docRoot: extracted.docRoot } : {}),
    startCommand,
  }
}

/**
 * Resolves the start command from package.json.
 * Fails closed (returns null) if package.json is missing or lacks a valid start script.
 */
async function resolveStartCommand(workspaceRoot: string): Promise<string | null> {
  try {
    const pkgPath = path.join(workspaceRoot, 'package.json')
    const raw = await fs.readFile(pkgPath, 'utf8')
    const pkg: unknown = JSON.parse(raw)
    if (
      pkg &&
      typeof pkg === 'object' &&
      'scripts' in pkg &&
      pkg.scripts &&
      typeof pkg.scripts === 'object' &&
      'start' in pkg.scripts &&
      typeof pkg.scripts.start === 'string' &&
      pkg.scripts.start.trim().length > 0
    ) {
      return 'npm start'
    }
  } catch {
    return null
  }
  return null
}

/**
 * Searches the AST for an HTTP route call that encompasses `affectedLine` (if specified)
 * and connects a GET parameter to a vulnerable filesystem operation.
 */
function findRouteContractInAst(
  sourceFile: ts.SourceFile,
  affectedLine: number | undefined,
): ExtractedRoute | null {
  // Reject multi-file or chained router prefixes like app.use('/api', router)
  if (hasImportedRouterPrefix(sourceFile)) {
    return null
  }

  const candidateRoutes: ExtractedRoute[] = []

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const route = tryAnalyzeRouteCall(node, sourceFile, affectedLine)
      if (route) {
        candidateRoutes.push(route)
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)

  if (candidateRoutes.length === 1) {
    const first = candidateRoutes[0]
    return first ? first : null
  }
  return null
}

/**
 * Checks whether the source contains an imported router prefix chain like
 * `app.use('/prefix', importedRouter)`.
 */
function hasImportedRouterPrefix(sourceFile: ts.SourceFile): boolean {
  let hasPrefix = false
  function check(node: ts.Node) {
    if (hasPrefix) return
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      if (
        ts.isPropertyAccessExpression(expr) &&
        (expr.name.text === 'use' || expr.name.text === 'route')
      ) {
        const firstArg = node.arguments[0]
        const secondArg = node.arguments[1]
        if (
          firstArg &&
          secondArg &&
          (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) &&
          ts.isIdentifier(secondArg)
        ) {
          hasPrefix = true
          return
        }
      }
    }
    ts.forEachChild(node, check)
  }
  check(sourceFile)
  return hasPrefix
}

/**
 * Inspects a call expression to determine if it is a supported GET route handler.
 */
function tryAnalyzeRouteCall(
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
  affectedLine: number | undefined,
): ExtractedRoute | null {
  const expr = call.expression
  if (!ts.isPropertyAccessExpression(expr)) {
    return null
  }

  const methodName = expr.name.text.toLowerCase()
  const callerName = ts.isIdentifier(expr.expression) ? expr.expression.text.toLowerCase() : ''

  // Only Express/Fastify/Hono router callers
  const isRouterCaller =
    callerName === 'app' ||
    callerName === 'router' ||
    callerName === 'server' ||
    callerName === 'fastify' ||
    callerName === 'hono' ||
    callerName === 'c'

  if (!isRouterCaller) {
    return null
  }

  // Reject unsupported HTTP methods (POST, PUT, DELETE, PATCH, etc.)
  if (methodName !== 'get') {
    return null
  }

  if (call.arguments.length < 2) {
    return null
  }

  const pathArg = call.arguments[0]
  if (!pathArg) {
    return null
  }

  // Route path must be a string literal or no-substitution template
  if (!ts.isStringLiteral(pathArg) && !ts.isNoSubstitutionTemplateLiteral(pathArg)) {
    // Dynamic routes, regex routes, template expressions -> reject
    return null
  }

  const routePath = pathArg.text

  // Reject wildcard routes or regex patterns
  if (routePath.includes('*') || routePath.startsWith('^') || routePath.endsWith('$')) {
    return null
  }

  // Proximity check: if affectedLine is provided, the call or handler must encompass it
  if (affectedLine !== undefined) {
    const startLine = sourceFile.getLineAndCharacterOfPosition(call.getStart(sourceFile)).line + 1
    const endLine = sourceFile.getLineAndCharacterOfPosition(call.getEnd()).line + 1
    if (affectedLine < startLine || affectedLine > endLine) {
      return null
    }
  }

  // Find handler function (arrow function or function expression)
  const handlerArg = call.arguments[call.arguments.length - 1]
  if (!handlerArg || (!ts.isArrowFunction(handlerArg) && !ts.isFunctionExpression(handlerArg))) {
    // Unconnected helper function identifier or external reference
    return null
  }

  // Detect framework
  let framework: 'express' | 'fastify' | 'hono' = 'express'
  if (callerName === 'fastify') {
    framework = 'fastify'
  } else if (callerName === 'hono' || callerName === 'c') {
    framework = 'hono'
  } else {
    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const mod = stmt.moduleSpecifier.text
        if (mod === 'fastify' || mod.startsWith('fastify/')) {
          framework = 'fastify'
          break
        }
        if (mod === 'hono' || mod.startsWith('hono/')) {
          framework = 'hono'
          break
        }
      }
    }
  }

  // Analyze parameters and data flow inside handler body
  return analyzeHandlerDataFlow(routePath, handlerArg, sourceFile, affectedLine, framework)
}

interface ParamInfo {
  paramType: 'query' | 'path'
  paramName: string
}

interface Scope {
  parent?: Scope
  bindings: Map<string, ParamInfo | null>
  docRoots: Map<string, string | null>
}

interface ConnectedSink {
  paramType: 'query' | 'path'
  paramName: string
  docRoot?: string
  startLine: number
  endLine: number
}

function lookupParamInScope(name: string, scope: Scope): ParamInfo | null {
  let curr: Scope | undefined = scope
  while (curr) {
    if (curr.bindings.has(name)) {
      return curr.bindings.get(name) ?? null
    }
    curr = curr.parent
  }
  return null
}

function lookupDocRootInScope(name: string, scope: Scope): string | null {
  let curr: Scope | undefined = scope
  while (curr) {
    if (curr.docRoots.has(name)) {
      return curr.docRoots.get(name) ?? null
    }
    curr = curr.parent
  }
  return null
}

function invalidateVariableAcrossScopes(name: string, scope: Scope): void {
  let curr: Scope | undefined = scope
  while (curr) {
    if (curr.bindings.has(name)) {
      curr.bindings.set(name, null)
      curr.docRoots.delete(name)
    }
    curr = curr.parent
  }
}

function extractParamFromExpr(expr: ts.Expression): ParamInfo | null {
  // 1. req.query.file or req.params.file
  if (ts.isPropertyAccessExpression(expr)) {
    const parentExpr = expr.expression
    if (ts.isPropertyAccessExpression(parentExpr)) {
      const obj = parentExpr.expression
      const prop = parentExpr.name.text
      if (ts.isIdentifier(obj) && (obj.text === 'req' || obj.text === 'request')) {
        if (prop === 'query') return { paramType: 'query', paramName: expr.name.text }
        if (prop === 'params') return { paramType: 'path', paramName: expr.name.text }
      }
    }
  }

  // 2. req.query['file'] or req.params['file']
  if (ts.isElementAccessExpression(expr)) {
    const parentExpr = expr.expression
    if (ts.isPropertyAccessExpression(parentExpr) && ts.isStringLiteral(expr.argumentExpression)) {
      const obj = parentExpr.expression
      const prop = parentExpr.name.text
      const key = expr.argumentExpression.text
      if (ts.isIdentifier(obj) && (obj.text === 'req' || obj.text === 'request')) {
        if (prop === 'query') return { paramType: 'query', paramName: key }
        if (prop === 'params') return { paramType: 'path', paramName: key }
      }
    }
  }

  // 3. c.req.query('file') or c.req.param('file')
  if (ts.isCallExpression(expr)) {
    const fn = expr.expression
    if (ts.isPropertyAccessExpression(fn)) {
      const methodName = fn.name.text
      const inner = fn.expression
      if (
        ts.isPropertyAccessExpression(inner) &&
        inner.name.text === 'req' &&
        ts.isIdentifier(inner.expression) &&
        inner.expression.text === 'c'
      ) {
        const firstArg = expr.arguments[0]
        if (firstArg && ts.isStringLiteral(firstArg)) {
          const key = firstArg.text
          if (methodName === 'query') return { paramType: 'query', paramName: key }
          if (methodName === 'param') return { paramType: 'path', paramName: key }
        }
      }
    }
  }

  return null
}

function resolvePathCall(
  call: ts.CallExpression,
  scope: Scope,
): { paramType: 'query' | 'path'; paramName: string; docRoot?: string } | null {
  const fn = call.expression
  if (
    ts.isPropertyAccessExpression(fn) &&
    ts.isIdentifier(fn.expression) &&
    fn.expression.text === 'path' &&
    (fn.name.text === 'join' || fn.name.text === 'resolve')
  ) {
    let matchedParam: ParamInfo | null = null
    let matchedDocRoot: string | undefined

    for (const arg of call.arguments) {
      if (ts.isStringLiteral(arg) && arg.text !== '.' && arg.text !== '..') {
        matchedDocRoot = arg.text
      }
      if (ts.isIdentifier(arg)) {
        const param = lookupParamInScope(arg.text, scope)
        if (param) {
          matchedParam = param
        }
      }
      const inlineParam = extractParamFromExpr(arg)
      if (inlineParam) {
        matchedParam = inlineParam
      }
    }

    if (matchedParam) {
      return {
        paramType: matchedParam.paramType,
        paramName: matchedParam.paramName,
        ...(matchedDocRoot ? { docRoot: matchedDocRoot } : {}),
      }
    }
  }
  return null
}

function resolveSinkConnectionInScope(
  sinkArg: ts.Expression,
  scope: Scope,
): { paramType: 'query' | 'path'; paramName: string; docRoot?: string } | null {
  // Case 1: sinkArg is an inline parameter expression, e.g. req.query.file
  const inlineParam = extractParamFromExpr(sinkArg)
  if (inlineParam) {
    return {
      paramType: inlineParam.paramType,
      paramName: inlineParam.paramName,
    }
  }

  // Case 2: sinkArg is a direct identifier
  if (ts.isIdentifier(sinkArg)) {
    const param = lookupParamInScope(sinkArg.text, scope)
    if (param) {
      const docRoot = lookupDocRootInScope(sinkArg.text, scope)
      return {
        paramType: param.paramType,
        paramName: param.paramName,
        ...(docRoot ? { docRoot } : {}),
      }
    }
    return null
  }

  // Case 3: sinkArg is path.join(dir, file) or path.resolve(dir, file)
  if (ts.isCallExpression(sinkArg)) {
    return resolvePathCall(sinkArg, scope)
  }

  return null
}

function tryMatchSinkCall(
  call: ts.CallExpression,
  scope: Scope,
  sourceFile: ts.SourceFile,
): ConnectedSink | null {
  const expr = call.expression
  let isFsSink = false
  let sinkArg: ts.Expression | undefined

  if (ts.isPropertyAccessExpression(expr)) {
    const method = expr.name.text
    const obj = expr.expression

    // res.sendFile(path) or res.download(path) or reply.sendFile(path)
    if (method === 'sendFile' || method === 'download') {
      isFsSink = true
      sinkArg = call.arguments[0]
    }

    // fs.readFile(path), fs.readFileSync(path), fs.createReadStream(path), fs.open(path)
    if (
      method === 'readFile' ||
      method === 'readFileSync' ||
      method === 'createReadStream' ||
      method === 'open'
    ) {
      if (
        ts.isIdentifier(obj) &&
        (obj.text === 'fs' ||
          obj.text === 'fsp' ||
          obj.text === 'fsPromises' ||
          obj.text === 'promises')
      ) {
        isFsSink = true
        sinkArg = call.arguments[0]
      }
    }
  }

  if (!isFsSink || !sinkArg) {
    return null
  }

  const connection = resolveSinkConnectionInScope(sinkArg, scope)
  if (!connection) {
    return null
  }

  const startLine = sourceFile.getLineAndCharacterOfPosition(call.getStart(sourceFile)).line + 1
  const endLine = sourceFile.getLineAndCharacterOfPosition(call.getEnd()).line + 1

  return {
    paramType: connection.paramType,
    paramName: connection.paramName,
    ...(connection.docRoot ? { docRoot: connection.docRoot } : {}),
    startLine,
    endLine,
  }
}

/**
 * Analyzes the handler function body to find:
 * 1. The input parameter (query vs path) within lexical scope.
 * 2. Invalidation of variables that are reassigned or mutated.
 * 3. The vulnerable filesystem sink call(s).
 * 4. Verified unambiguous connection from parameter to sink.
 */
function analyzeHandlerDataFlow(
  routePath: string,
  handler: ts.ArrowFunction | ts.FunctionExpression,
  sourceFile: ts.SourceFile,
  affectedLine: number | undefined,
  framework: 'express' | 'fastify' | 'hono',
): ExtractedRoute | null {
  const rootScope: Scope = {
    bindings: new Map(),
    docRoots: new Map(),
  }

  // If routePath contains :paramName, register path param candidate in root scope
  const pathMatch = routePath.match(/:([A-Za-z0-9_]+)/)
  const routePathParamName = pathMatch ? pathMatch[1] : null
  if (routePathParamName) {
    rootScope.bindings.set(routePathParamName, {
      paramType: 'path',
      paramName: routePathParamName,
    })
  }

  const connectedSinks: ConnectedSink[] = []

  function traverse(node: ts.Node, currentScope: Scope) {
    // 1. Block scope creation
    if (ts.isBlock(node)) {
      const childScope: Scope = {
        parent: currentScope,
        bindings: new Map(),
        docRoots: new Map(),
      }
      ts.forEachChild(node, (child) => traverse(child, childScope))
      return
    }

    // 2. Variable declarations
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) {
        const varName = node.name.text
        if (node.initializer) {
          const init = node.initializer
          const inlineParam = extractParamFromExpr(init)
          if (inlineParam) {
            currentScope.bindings.set(varName, inlineParam)
          } else if (ts.isIdentifier(init)) {
            const aliasParam = lookupParamInScope(init.text, currentScope)
            if (aliasParam) {
              currentScope.bindings.set(varName, aliasParam)
              const aliasDocRoot = lookupDocRootInScope(init.text, currentScope)
              if (aliasDocRoot) {
                currentScope.docRoots.set(varName, aliasDocRoot)
              }
            } else {
              currentScope.bindings.set(varName, null)
            }
          } else if (ts.isCallExpression(init)) {
            const pathCall = resolvePathCall(init, currentScope)
            if (pathCall) {
              currentScope.bindings.set(varName, {
                paramType: pathCall.paramType,
                paramName: pathCall.paramName,
              })
              if (pathCall.docRoot) {
                currentScope.docRoots.set(varName, pathCall.docRoot)
              }
            } else {
              currentScope.bindings.set(varName, null)
            }
          } else {
            // Unrelated initialization (e.g. const file = 'safe.txt')
            currentScope.bindings.set(varName, null)
          }
        } else {
          // Declaration without initializer (e.g. let file;)
          currentScope.bindings.set(varName, null)
        }
      } else if (ts.isObjectBindingPattern(node.name) && node.initializer) {
        // Destructuring: const { file } = req.query
        const init = node.initializer
        if (ts.isPropertyAccessExpression(init)) {
          const prop = init.name.text
          const obj = init.expression
          if (ts.isIdentifier(obj) && (obj.text === 'req' || obj.text === 'request')) {
            for (const elem of node.name.elements) {
              if (ts.isIdentifier(elem.name)) {
                const name = elem.name.text
                if (prop === 'query') {
                  currentScope.bindings.set(name, { paramType: 'query', paramName: name })
                } else if (prop === 'params') {
                  currentScope.bindings.set(name, { paramType: 'path', paramName: name })
                }
              }
            }
          }
        }
      }
    }

    // 3. Reassignments (invalidate mutated variable across all enclosing scopes)
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind
      if (
        op === ts.SyntaxKind.EqualsToken ||
        op === ts.SyntaxKind.PlusEqualsToken ||
        op === ts.SyntaxKind.MinusEqualsToken
      ) {
        if (ts.isIdentifier(node.left)) {
          const targetVar = node.left.text
          invalidateVariableAcrossScopes(targetVar, currentScope)
        }
      }
    }

    // 4. Sink detection
    if (ts.isCallExpression(node)) {
      const sinkCall = tryMatchSinkCall(node, currentScope, sourceFile)
      if (sinkCall) {
        connectedSinks.push(sinkCall)
      }
    }

    ts.forEachChild(node, (child) => traverse(child, currentScope))
  }

  traverse(handler.body, rootScope)

  if (connectedSinks.length === 0) {
    return null
  }

  let selectedSink: ConnectedSink | null = null

  if (affectedLine !== undefined) {
    const matching = connectedSinks.filter(
      (s) => affectedLine >= s.startLine && affectedLine <= s.endLine,
    )
    if (matching.length === 1) {
      const first = matching[0]
      if (first) {
        selectedSink = first
      }
    } else if (matching.length > 1) {
      const first = matching[0]
      if (first) {
        const allSame = matching.every(
          (s) =>
            s.paramType === first.paramType &&
            s.paramName === first.paramName &&
            s.docRoot === first.docRoot,
        )
        if (!allSame) {
          return null
        }
        selectedSink = first
      }
    }
  }

  if (!selectedSink) {
    if (connectedSinks.length === 1) {
      const first = connectedSinks[0]
      if (first) {
        selectedSink = first
      }
    } else {
      // Multiple candidate sinks exist and affectedLine did not select one uniquely -> fail closed
      return null
    }
  }

  if (!selectedSink) {
    return null
  }

  return {
    method: 'GET',
    framework,
    path: routePath,
    paramType: selectedSink.paramType,
    paramName: selectedSink.paramName,
    ...(selectedSink.docRoot ? { docRoot: selectedSink.docRoot } : {}),
  }
}

/**
 * Statically attempts to extract a listening port from the source AST (e.g. app.listen(8080)).
 */
function extractPort(sourceFile: ts.SourceFile): number | null {
  let detectedPort: number | null = null

  function visit(node: ts.Node) {
    if (detectedPort !== null) return

    if (ts.isCallExpression(node)) {
      const expr = node.expression
      if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'listen') {
        const firstArg = node.arguments[0]
        if (firstArg && ts.isNumericLiteral(firstArg)) {
          const val = Number.parseInt(firstArg.text, 10)
          if (!Number.isNaN(val) && val > 0 && val < 65536) {
            detectedPort = val
            return
          }
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return detectedPort
}

// ---------------------------------------------------------------------------
// In-Container Probe Harness Generator
// ---------------------------------------------------------------------------

export interface ReproHarnessOptions {
  readonly canaryFileName?: string
  readonly canaryRelativePayload?: string
  readonly legitimateResource?: string
}

/**
 * Generates the self-contained CommonJS in-container probe harness script.
 * Runs inside the container, spawns the server, drains stdout/stderr, runs differential probes,
 * validates cryptographic canary disclosure, and outputs structured JSON.
 */
export function generateReproHarness(
  contract: RouteContract,
  options?: ReproHarnessOptions,
): string {
  const canaryPath = options?.canaryFileName
    ? `/adamant-canary/${options.canaryFileName}`
    : CONTAINER_CANARY_PATH
  const canaryPayload = options?.canaryRelativePayload ?? '../../../../adamant-canary/proof.txt'
  const legitimateResource = options?.legitimateResource ?? 'static/index.html'

  return `/**
 * Adamant — Worker CWE-22 In-Container Reproduction Probe Harness
 * Generated dynamically for RouteContract: ${contract.method} ${contract.path}
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const PORT = ${contract.port};
const ROUTE_PATH = ${JSON.stringify(contract.path)};
const PARAM_TYPE = ${JSON.stringify(contract.paramType)};
const PARAM_NAME = ${JSON.stringify(contract.paramName)};
const FRAMEWORK = ${JSON.stringify(contract.framework)};
const START_COMMAND = ${JSON.stringify(contract.startCommand)};
const CANARY_PATH = ${JSON.stringify(canaryPath)};

const HARNESS_RESULT_START = ${JSON.stringify(HARNESS_RESULT_START)};
const HARNESS_RESULT_END = ${JSON.stringify(HARNESS_RESULT_END)};

const MAX_RESPONSE_BYTES = 1024 * 1024; // 1MB limit
const STARTUP_TIMEOUT_MS = 10000;
const PROBE_TIMEOUT_MS = 5000;

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sendHttpRequest(targetPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: targetPath,
        method: 'GET',
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_RESPONSE_BYTES) {
            chunks.push(chunk);
          } else {
            truncated = true;
            req.destroy();
          }
        });

        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body,
            hash: sha256(body),
            truncated,
          });
        });

        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out after ' + PROBE_TIMEOUT_MS + 'ms'));
    });

    req.on('error', reject);
    req.end();
  });
}

function buildRequestPath(payload) {
  if (PARAM_TYPE === 'query') {
    // Preserve query string characters without double-encoding %
    const separator = ROUTE_PATH.includes('?') ? '&' : '?';
    return ROUTE_PATH + separator + PARAM_NAME + '=' + payload;
  } else {
    // Path parameter: for Express, slashes are encoded as %2F to pass through single path segment
    // Express decodeURIComponent decodes %2F into / for req.params[PARAM_NAME]
    const encodedSegment = payload.includes('/') ? payload.replace(/\\//g, '%2F') : payload;
    return ROUTE_PATH.replace(':' + PARAM_NAME, encodedSegment);
  }
}

async function waitForServerReady(deadline) {
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(
          {
            host: '127.0.0.1',
            port: PORT,
            path: '/',
            timeout: 1000,
          },
          (res) => {
            res.resume();
            resolve();
          }
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('timeout'));
        });
      });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return false;
}

async function main() {
  let child = null;
  let cleanedUp = false;

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;

    if (child && child.pid && !child.killed) {
      try {
        if (process.platform !== 'win32') {
          process.kill(-child.pid, 'SIGTERM');
        } else {
          child.kill('SIGTERM');
        }
      } catch {}

      setTimeout(() => {
        try {
          if (process.platform !== 'win32') {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {}
      }, 1000).unref();
    }
  }

  process.on('SIGTERM', () => {
    cleanup();
    process.exit(1);
  });
  process.on('SIGINT', () => {
    cleanup();
    process.exit(1);
  });
  process.on('exit', () => {
    cleanup();
  });

  // Read canary token if file exists
  let canaryToken = null;
  try {
    canaryToken = fs.readFileSync(CANARY_PATH, 'utf8').trim();
  } catch {}

  let serverLogs = '';
  const MAX_LOG_BYTES = 64 * 1024; // 64 KB limit

  function drainStream(stream) {
    if (!stream) return;
    stream.on('data', (chunk) => {
      if (serverLogs.length < MAX_LOG_BYTES) {
        const remaining = MAX_LOG_BYTES - serverLogs.length;
        serverLogs += chunk.toString('utf8').slice(0, remaining);
      }
      // Stream remains in flowing mode so child write pipe buffer never exhausts
    });
  }

  function emitResult(data) {
    if (serverLogs && !data.serverLogs) {
      data.serverLogs = serverLogs;
    }
    console.log(HARNESS_RESULT_START);
    console.log(JSON.stringify(data, null, 2));
    console.log(HARNESS_RESULT_END);
  }

  try {
    // Spawn server process directly without shell wrapper to avoid PID decoupling
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    child = cp.spawn(npmCmd, ['start'], {
      shell: false,
      cwd: process.cwd(),
      detached: process.platform !== 'win32',
      env: Object.assign({}, process.env, {
        PORT: String(PORT),
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    drainStream(child.stdout);
    drainStream(child.stderr);

    child.on('error', (err) => {
      emitResult({
        status: 'error',
        reason: 'Child process failed to spawn: ' + (err.message || String(err)),
      });
      process.exit(1);
    });

    const readyDeadline = Date.now() + STARTUP_TIMEOUT_MS;
    const isReady = await waitForServerReady(readyDeadline);

    if (!isReady) {
      emitResult({
        status: 'inconclusive',
        reason: 'Server did not respond within startup timeout of ' + STARTUP_TIMEOUT_MS + 'ms',
      });
      cleanup();
      process.exit(1);
    }

    // Probe 1: Baseline non-existent resource
    const baselineId = 'adamant-baseline-404-' + crypto.randomUUID();
    const baselinePath = buildRequestPath(baselineId);
    let baselineRes;
    try {
      baselineRes = await sendHttpRequest(baselinePath);
    } catch (err) {
      emitResult({
        status: 'inconclusive',
        reason: 'Baseline probe failed: ' + (err.message || String(err)),
      });
      cleanup();
      return;
    }

    // Requirement A: If baseline response contains the canary token, reject reproduction immediately
    if (canaryToken && baselineRes.body.includes(canaryToken)) {
      emitResult({
        status: 'inconclusive',
        reason: 'Baseline response disclosed canary token (global or startup leak detected)',
        evidence: {
          baselineStatus: baselineRes.statusCode,
          baselineHash: baselineRes.hash,
        },
      });
      cleanup();
      return;
    }

    // Probe 2: Legitimate resource probe
    const legitimatePath = buildRequestPath('${legitimateResource.replace(/'/g, "\\'")}');
    let legitimateRes = null;
    try {
      legitimateRes = await sendHttpRequest(legitimatePath);
      if ([401, 403, 500].includes(legitimateRes.statusCode)) {
        emitResult({
          status: 'inconclusive',
          reason: 'Legitimate request returned status ' + legitimateRes.statusCode + ' (endpoint auth-gated or broken)',
        });
        cleanup();
        return;
      }
    } catch {}

    // Probe 3: Canary disclosure probe (Cryptographic proof)
    // Secret canary token is NEVER in the payload or URL
    const canaryPayload = '${canaryPayload.replace(/'/g, "\\'")}';
    const canaryRequestPath = buildRequestPath(canaryPayload);
    let canaryRes = null;
    let canaryDisclosed = false;

    try {
      canaryRes = await sendHttpRequest(canaryRequestPath);
      canaryDisclosed =
        Boolean(canaryToken) &&
        !baselineRes.body.includes(canaryToken) &&
        canaryRes.hash !== baselineRes.hash &&
        canaryRes.body.includes(canaryToken);
    } catch {}

    // Probe 4: Secondary /etc/passwd disclosure probe
    const passwdPayload = '../../../../etc/passwd';
    const passwdRequestPath = buildRequestPath(passwdPayload);
    let passwdRes = null;
    let passwdDisclosed = false;

    try {
      passwdRes = await sendHttpRequest(passwdRequestPath);
      const passwdRegex = /^root:x?:0:0:[^:]*:[^:]*:[^\\n]+/m;
      const passwdSecondary = /(daemon|bin|sys|nobody|node):x?:/m;
      passwdDisclosed =
        passwdRes.statusCode === 200 &&
        passwdRes.hash !== baselineRes.hash &&
        passwdRegex.test(passwdRes.body) &&
        passwdSecondary.test(passwdRes.body) &&
        !passwdRes.body.includes('<html') &&
        !passwdRes.body.includes('{"') &&
        !passwdRes.body.includes(passwdPayload);
    } catch {}

    // Evaluate an individual probe's outcome:
    // - 'missing': Probe did not execute or connection failed
    // - 'disclosed': Target secret/signature confirmed disclosed
    // - 'safe': Safely blocked (400, 403, 404) OR identical to baseline response
    // - 'anomalous': Returned HTTP 200 with hash differing from baseline without confirmed token disclosure
    // - 'inconclusive': Other unexpected status code (e.g. 500, redirect)
    function evaluateProbe(res, disclosed) {
      if (!res) return 'missing';
      if (disclosed) return 'disclosed';
      if (res.hash === baselineRes.hash || [400, 403, 404].includes(res.statusCode)) {
        return 'safe';
      }
      if (res.statusCode === 200 && res.hash !== baselineRes.hash) {
        return 'anomalous';
      }
      return 'inconclusive';
    }

    const canaryStatus = evaluateProbe(canaryRes, canaryDisclosed);
    const passwdStatus = evaluateProbe(passwdRes, passwdDisclosed);

    // Classify result fail-closed:
    if (canaryDisclosed) {
      emitResult({
        status: 'reproduced',
        evidence: {
          proofType: 'canary',
          baselineStatus: baselineRes.statusCode,
          baselineHash: baselineRes.hash,
          traversalStatus: canaryRes.statusCode,
          traversalHash: canaryRes.hash,
        },
      });
    } else if (passwdDisclosed) {
      // Reported as secondary evidence, not cryptographic proof
      emitResult({
        status: 'inconclusive',
        reason: 'Secondary /etc/passwd matched but canary disclosure was unconfirmed',
        evidence: {
          proofType: 'passwd',
          baselineStatus: baselineRes.statusCode,
          baselineHash: baselineRes.hash,
          traversalStatus: passwdRes.statusCode,
        },
      });
    } else if (canaryStatus === 'anomalous' || passwdStatus === 'anomalous') {
      emitResult({
        status: 'inconclusive',
        reason: 'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
        evidence: {
          baselineStatus: baselineRes.statusCode,
          baselineHash: baselineRes.hash,
          canaryStatus: canaryRes ? canaryRes.statusCode : undefined,
          canaryHash: canaryRes ? canaryRes.hash : undefined,
          passwdStatus: passwdRes ? passwdRes.statusCode : undefined,
          passwdHash: passwdRes ? passwdRes.hash : undefined,
        },
      });
    } else if (canaryStatus === 'safe' && passwdStatus === 'safe') {
      emitResult({
        status: 'not_reproduced',
        evidence: {
          baselineStatus: baselineRes.statusCode,
          baselineHash: baselineRes.hash,
          canaryStatus: canaryRes.statusCode,
          passwdStatus: passwdRes.statusCode,
        },
      });
    } else {
      emitResult({
        status: 'inconclusive',
        reason: 'Traversal probes could not confirm disclosure or safe blockage',
        evidence: {
          baselineStatus: baselineRes ? baselineRes.statusCode : undefined,
          canaryStatus: canaryRes ? canaryRes.statusCode : undefined,
          passwdStatus: passwdRes ? passwdRes.statusCode : undefined,
        },
      });
    }
  } catch (err) {
    emitResult({
      status: 'error',
      reason: 'Unexpected error during probe harness: ' + (err.message || String(err)),
    });
    cleanup();
    process.exit(1);
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`
}

// ---------------------------------------------------------------------------
// Isolated Dual-Container Supervisor Script Generator
// ---------------------------------------------------------------------------

export interface SupervisorScriptOptions {
  readonly canaryFileName: string
  readonly canaryRelativePayload: string
  readonly legitimateResource: string
  readonly canaryToken: string
}

/**
 * Generates the supervisor script executed inside the Probe Supervisor container.
 * Communicates with the Application container over the shared loopback network namespace
 * (--network container:<appContainerName>), runs differential probes, and emits structured JSON.
 */
export function generateSupervisorScript(
  contract: RouteContract,
  options: SupervisorScriptOptions,
): string {
  return `/**
 * Adamant — Worker CWE-22 In-Container Reproduction Probe Supervisor
 * Runs in isolated supervisor container sharing loopback network with app.
 */
'use strict';

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');

const PORT = ${contract.port};
const ROUTE_PATH = ${JSON.stringify(contract.path)};
const PARAM_TYPE = ${JSON.stringify(contract.paramType)};
const PARAM_NAME = ${JSON.stringify(contract.paramName)};
const FRAMEWORK = ${JSON.stringify(contract.framework)};
const CANARY_PATH = ${JSON.stringify(`/adamant-canary/${options.canaryFileName}`)};
const CANARY_PAYLOAD = ${JSON.stringify(options.canaryRelativePayload)};
const LEGITIMATE_RESOURCE = ${JSON.stringify(options.legitimateResource)};

const HARNESS_RESULT_START = ${JSON.stringify(HARNESS_RESULT_START)};
const HARNESS_RESULT_END = ${JSON.stringify(HARNESS_RESULT_END)};

const MAX_RESPONSE_BYTES = 1024 * 1024;
const STARTUP_TIMEOUT_MS = 10000;
const PROBE_TIMEOUT_MS = 5000;

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sendHttpRequest(targetPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: targetPath,
        method: 'GET',
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_RESPONSE_BYTES) {
            chunks.push(chunk);
          } else {
            truncated = true;
            req.destroy();
          }
        });

        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body,
            hash: sha256(body),
            truncated,
          });
        });

        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out after ' + PROBE_TIMEOUT_MS + 'ms'));
    });

    req.on('error', reject);
    req.end();
  });
}

function buildRequestPath(payload) {
  if (PARAM_TYPE === 'query') {
    const separator = ROUTE_PATH.includes('?') ? '&' : '?';
    return ROUTE_PATH + separator + PARAM_NAME + '=' + payload;
  } else {
    const encodedSegment = payload.includes('/') ? payload.replace(/\\//g, '%2F') : payload;
    return ROUTE_PATH.replace(':' + PARAM_NAME, encodedSegment);
  }
}

async function waitForServerReady(deadline) {
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(
          {
            host: '127.0.0.1',
            port: PORT,
            path: '/',
            timeout: 1000,
          },
          (res) => {
            res.resume();
            resolve();
          }
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('timeout'));
        });
      });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return false;
}

function emitResult(data) {
  console.log(HARNESS_RESULT_START);
  console.log(JSON.stringify(data, null, 2));
  console.log(HARNESS_RESULT_END);
}

async function main() {
  let canaryToken = null;
  try {
    canaryToken = fs.readFileSync(CANARY_PATH, 'utf8').trim();
  } catch {}

  const readyDeadline = Date.now() + STARTUP_TIMEOUT_MS;
  const isReady = await waitForServerReady(readyDeadline);

  if (!isReady) {
    emitResult({
      status: 'inconclusive',
      reason: 'Server did not respond within startup timeout of ' + STARTUP_TIMEOUT_MS + 'ms',
    });
    return;
  }

  // Probe 1: Baseline non-existent resource
  const baselineId = 'adamant-baseline-404-' + crypto.randomUUID();
  const baselinePath = buildRequestPath(baselineId);
  let baselineRes;
  try {
    baselineRes = await sendHttpRequest(baselinePath);
  } catch (err) {
    emitResult({
      status: 'inconclusive',
      reason: 'Baseline probe failed: ' + (err.message || String(err)),
    });
    return;
  }

  // Strict Requirement A: If baseline response contains the canary token, reject reproduction immediately
  if (canaryToken && baselineRes.body.includes(canaryToken)) {
    emitResult({
      status: 'inconclusive',
      reason: 'Baseline response disclosed the canary token (global or startup leak detected)',
      evidence: {
        baselineStatus: baselineRes.statusCode,
        baselineHash: baselineRes.hash,
      },
    });
    return;
  }

  // Probe 2: Legitimate resource probe
  const legitimatePath = buildRequestPath(LEGITIMATE_RESOURCE);
  let legitimateRes = null;
  try {
    legitimateRes = await sendHttpRequest(legitimatePath);
    if ([401, 403, 500].includes(legitimateRes.statusCode)) {
      emitResult({
        status: 'inconclusive',
        reason: 'Legitimate request returned status ' + legitimateRes.statusCode + ' (endpoint auth-gated or broken)',
      });
      return;
    }
  } catch (err) {
    emitResult({
      status: 'inconclusive',
      reason: 'Legitimate resource probe failed: ' + (err.message || String(err)),
    });
    return;
  }

  // Probe 3: Canary disclosure probe (Cryptographic proof)
  const canaryRequestPath = buildRequestPath(CANARY_PAYLOAD);
  let canaryRes = null;
  let canaryDisclosed = false;

  try {
    canaryRes = await sendHttpRequest(canaryRequestPath);
    canaryDisclosed =
      Boolean(canaryToken) &&
      !baselineRes.body.includes(canaryToken) &&
      canaryRes.hash !== baselineRes.hash &&
      canaryRes.body.includes(canaryToken);
  } catch {}

  // Probe 4: Secondary /etc/passwd disclosure probe
  const passwdPayload = '../../../../etc/passwd';
  const passwdRequestPath = buildRequestPath(passwdPayload);
  let passwdRes = null;
  let passwdDisclosed = false;

  try {
    passwdRes = await sendHttpRequest(passwdRequestPath);
    const passwdRegex = /^root:x?:0:0:[^:]*:[^:]*:[^\\n]+/m;
    const passwdSecondary = /(daemon|bin|sys|nobody|node):x?:/m;
    passwdDisclosed =
      passwdRes.statusCode === 200 &&
      passwdRes.hash !== baselineRes.hash &&
      passwdRegex.test(passwdRes.body) &&
      passwdSecondary.test(passwdRes.body) &&
      !passwdRes.body.includes('<html') &&
      !passwdRes.body.includes('{"') &&
      !passwdRes.body.includes(passwdPayload);
  } catch {}

  // Evaluate an individual probe's outcome:
  // - 'missing': Probe did not execute or connection failed
  // - 'disclosed': Target secret/signature confirmed disclosed
  // - 'safe': Safely blocked (400, 403, 404) OR identical to baseline response
  // - 'anomalous': Returned HTTP 200 with hash differing from baseline without confirmed token disclosure
  // - 'inconclusive': Other unexpected status code (e.g. 500, redirect)
  function evaluateProbe(res, disclosed) {
    if (!res) return 'missing';
    if (disclosed) return 'disclosed';
    if (res.hash === baselineRes.hash || [400, 403, 404].includes(res.statusCode)) {
      return 'safe';
    }
    if (res.statusCode === 200 && res.hash !== baselineRes.hash) {
      return 'anomalous';
    }
    return 'inconclusive';
  }

  const canaryStatus = evaluateProbe(canaryRes, canaryDisclosed);
  const passwdStatus = evaluateProbe(passwdRes, passwdDisclosed);

  // Classify result fail-closed:
  if (canaryDisclosed) {
    emitResult({
      status: 'reproduced',
      evidence: {
        proofType: 'canary',
        baselineStatus: baselineRes.statusCode,
        baselineHash: baselineRes.hash,
        traversalStatus: canaryRes.statusCode,
        traversalHash: canaryRes.hash,
      },
    });
  } else if (passwdDisclosed) {
    emitResult({
      status: 'inconclusive',
      reason: 'Secondary /etc/passwd matched but canary disclosure was unconfirmed',
      evidence: {
        proofType: 'passwd',
        baselineStatus: baselineRes.statusCode,
        baselineHash: baselineRes.hash,
        traversalStatus: passwdRes.statusCode,
      },
    });
  } else if (canaryStatus === 'anomalous' || passwdStatus === 'anomalous') {
    emitResult({
      status: 'inconclusive',
      reason: 'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
      evidence: {
        baselineStatus: baselineRes.statusCode,
        baselineHash: baselineRes.hash,
        canaryStatus: canaryRes ? canaryRes.statusCode : undefined,
        canaryHash: canaryRes ? canaryRes.hash : undefined,
        passwdStatus: passwdRes ? passwdRes.statusCode : undefined,
        passwdHash: passwdRes ? passwdRes.hash : undefined,
      },
    });
  } else if (canaryStatus === 'safe' && passwdStatus === 'safe') {
    emitResult({
      status: 'not_reproduced',
      evidence: {
        baselineStatus: baselineRes.statusCode,
        baselineHash: baselineRes.hash,
        canaryStatus: canaryRes.statusCode,
        passwdStatus: passwdRes.statusCode,
      },
    });
  } else {
    emitResult({
      status: 'inconclusive',
      reason: 'Traversal probes could not confirm disclosure or safe blockage',
      evidence: {
        baselineStatus: baselineRes ? baselineRes.statusCode : undefined,
        canaryStatus: canaryRes ? canaryRes.statusCode : undefined,
        passwdStatus: passwdRes ? passwdRes.statusCode : undefined,
      },
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`
}

// ---------------------------------------------------------------------------
// Legitimate Resource Discovery & Dynamic Path Calculation
// ---------------------------------------------------------------------------

const COMMON_LEGITIMATE_FILENAMES = ['index.html', 'index.htm', 'robots.txt', 'favicon.ico']

/**
 * Discovers a real, safe file under the document root to serve as legitimate sanity probe.
 * Returns relative POSIX path from the document root, or null if no eligible file is found.
 */
export async function discoverLegitimateResource(
  workspaceRoot: string,
  docRoot?: string,
): Promise<string | null> {
  const resolvedWorkspace = path.resolve(workspaceRoot)
  const targetDir = path.resolve(resolvedWorkspace, docRoot ?? '.')

  let realWorkspace: string
  let realTargetDir: string
  try {
    realWorkspace = await fs.realpath(resolvedWorkspace)
    realTargetDir = await fs.realpath(targetDir)
  } catch {
    return null
  }

  if (!lexicallyInside(realWorkspace, realTargetDir) && realWorkspace !== realTargetDir) {
    return null
  }

  // 1. Check priority filenames first
  for (const name of COMMON_LEGITIMATE_FILENAMES) {
    const candidatePath = path.join(realTargetDir, name)
    try {
      const stat = await fs.stat(candidatePath)
      if (stat.isFile()) {
        return name
      }
    } catch {
      // not found, continue
    }
  }

  // 2. Scan directory entries for static web assets (excluding code and config files)
  try {
    const entries = await fs.readdir(realTargetDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const name = entry.name
      if (name.startsWith('.')) continue
      if (/(^|[._-])(env|secret|key|token|credential|id_rsa|pem)/i.test(name)) continue
      if (/\.(ts|js|mjs|cjs|json|map|lock|yaml|yml)$/i.test(name)) continue
      if (name === 'package.json' || name === 'tsconfig.json') continue
      return name
    }
  } catch {
    return null
  }

  return null
}

/**
 * Calculates the dynamic relative traversal path from the container document root
 * to the external canary mount at /adamant-canary/<canaryFileName>.
 */
export function calculateCanaryPath(
  docRoot: string | undefined,
  canaryFileName: string,
): {
  rawRelative: string
  payload: string
} | null {
  if (
    docRoot &&
    (docRoot.startsWith('..') ||
      docRoot.includes('/../') ||
      docRoot.includes('\\..\\') ||
      docRoot.endsWith('/..') ||
      docRoot.endsWith('\\..'))
  ) {
    return null
  }

  const cleanDoc = docRoot ? path.posix.normalize(docRoot.replace(/^[/\\]+/, '')) : '.'
  const fromDir = path.posix.join('/workspace', cleanDoc)
  if (fromDir !== '/workspace' && !fromDir.startsWith('/workspace/')) {
    return null
  }

  const targetCanary = path.posix.join('/adamant-canary', canaryFileName)
  const rawRelative = path.posix.relative(fromDir, targetCanary)
  const resolved = path.posix.resolve(fromDir, rawRelative)

  if (resolved !== targetCanary || !rawRelative.startsWith('..')) {
    return null
  }

  return {
    rawRelative,
    payload: rawRelative,
  }
}

// ---------------------------------------------------------------------------
// Worker-Side Reproduction Orchestrator (Step C.3)
// ---------------------------------------------------------------------------

const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

export type WorkerReproductionStatus =
  'reproduced' | 'not_reproduced' | 'inconclusive' | 'execution_error'

export interface WorkerReproductionResult {
  readonly status: WorkerReproductionStatus
  readonly reproduced: boolean
  readonly reason?: string
  readonly evidence?: {
    readonly proofType?: 'canary' | 'passwd'
    readonly baselineStatus?: number
    readonly baselineHash?: string
    readonly traversalStatus?: number
    readonly traversalHash?: string
    readonly canaryStatus?: number
    readonly passwdStatus?: number
  }
  readonly contract?: RouteContract | null
  readonly serverLogs?: string
  readonly error?: string
}

export interface WorkerReproductionOptions {
  readonly runId: string
  readonly finding: {
    readonly findingId: string
    readonly cweId?: string | null
    readonly advisoryId?: string
    readonly affectedFile: string
    readonly affectedLine?: number
    readonly targetSha: string
    readonly targetBranch?: string
  }
  readonly repository?: {
    readonly owner: string
    readonly name: string
    readonly token?: () => Promise<string>
  }
  readonly workspaceRoot?: string
  readonly workspacePath?: string
  readonly cacheDir?: string
  readonly securityStore?: {
    markFindingStatus: (findingId: string, status: 'open' | 'reproduced') => Promise<void>
  }
  readonly docker?: Pick<DockerSandbox, 'run' | 'unavailable' | 'removeRunContainers'>
  readonly gitExec?: ExecGit
  readonly logger?: {
    info?: (message: string, meta?: Record<string, unknown>) => void
    warn?: (message: string, meta?: Record<string, unknown>) => void
    error?: (message: string, meta?: Record<string, unknown>) => void
  }
}

/**
 * Safely logs a finding lifecycle status update failure with sanitized diagnostic metadata.
 * Never throws or causes unhandled rejections, preserving best-effort worker cleanup.
 */
export function logFindingStatusError(
  logger:
    | {
        info?: (message: string, meta?: Record<string, unknown>) => void
        warn?: (message: string, meta?: Record<string, unknown>) => void
        error?: (message: string, meta?: Record<string, unknown>) => void
      }
    | undefined,
  meta: {
    runId?: string
    findingId: string
    targetStatus: 'open' | 'reproduced'
    error: unknown
  },
): void {
  try {
    const err = meta.error
    const errorName = err instanceof Error ? err.name : typeof err
    const code =
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      typeof (err as { code: unknown }).code === 'string'
        ? (err as { code: string }).code
        : undefined

    let rawMsg = err instanceof Error ? err.message : String(err)
    // Redact database connection strings (postgres://user:pass@host:port/db)
    rawMsg = rawMsg.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[redacted-db-url]')
    // Redact raw SQL queries and sensitive parameters
    rawMsg = rawMsg.replace(/\b(?:select|update|insert|delete|drop|alter)\b[\s\S]+/gi, '[sql]')
    const errorMessage = redactText(rawMsg).slice(0, 200)

    const payload: Record<string, unknown> = {
      ...(meta.runId ? { runId: meta.runId } : {}),
      findingId: meta.findingId,
      targetStatus: meta.targetStatus,
      errorName,
      ...(code ? { errorCode: code } : {}),
      errorMessage,
    }

    const logFn = logger?.warn ?? logger?.info
    logFn?.call(logger, 'graph_step failed to update finding status', payload)
  } catch {
    // Logging failure must never throw or crash the worker
  }
}

/**
 * Runs repository-aware CWE-22 traversal reproduction against the exact vulnerable target commit
 * inside isolated Docker containers.
 *
 * Evidence Integrity:
 * The random canary filename is included in the traversal request, so the application receives that filename.
 * Filename randomness alone does not prevent every possible false positive.
 * Evidence integrity combines AST route-to-sink dataflow connection, exact parameter mapping,
 * baseline differential verification, legitimate resource verification, and exact cryptographic
 * canary content verification.
 */
/**
 * Deterministically select an unprivileged container user identity (UID:GID)
 * that is guaranteed never to match the host workspace owner UID.
 * This ensures the container process is strictly a non-owner with respect to the workspace root.
 */
export function selectNonOwnerUser(wsOwnerUid: number | undefined): string {
  return wsOwnerUid === 10001 ? '10002:10002' : '10001:10001'
}

export async function runWorkerReproductionCheck(
  options: WorkerReproductionOptions,
): Promise<WorkerReproductionResult> {
  const targetSha = options.finding.targetSha?.trim()
  if (!targetSha || !COMMIT_SHA.test(targetSha)) {
    return {
      status: 'execution_error',
      reproduced: false,
      reason: 'Invalid or missing targetSha for reproduction check.',
    }
  }

  let reproWorkspace: string | null = null
  let git: GitWorkspace | null = null
  let canaryHostDir: string | null = null
  let supervisorHostDir: string | null = null
  let ephemeralCacheDir: string | null = null
  let originalWorkspaceMode: number | null = null
  let targetWorkspace: string | null = null
  let nodeModulesDir: string | null = null
  let originalNodeModulesMode: number | null = null

  const docker = options.docker ?? new DockerSandbox()

  try {
    // 1. Verify Docker availability
    const unavailableReason = await docker.unavailable?.()
    if (unavailableReason) {
      return {
        status: 'execution_error',
        reproduced: false,
        reason: unavailableReason,
      }
    }

    // 2. Prepare dedicated disposable reproduction workspace
    let activeWorkspace: string
    if (options.workspacePath && !options.repository) {
      activeWorkspace = path.resolve(options.workspacePath)
    } else {
      if (!options.repository) {
        return {
          status: 'execution_error',
          reproduced: false,
          reason: 'Either repository credentials or workspacePath must be provided.',
        }
      }
      const baseDir = options.workspaceRoot ?? os.tmpdir()
      reproWorkspace = path.join(baseDir, `adamant-repro-${options.runId}-${Date.now()}`)
      git = new GitWorkspace({
        runId: options.runId,
        dir: reproWorkspace,
        owner: options.repository.owner,
        name: options.repository.name,
        token: options.repository.token ?? (async () => ''),
        mirrorRoot: path.join(baseDir, '.mirrors'),
        ...(options.gitExec ? { exec: options.gitExec } : {}),
      })

      await git.init()
      await git.fetchSha(targetSha)
      await git.checkout(targetSha)

      // Host-side commit verification: git rev-parse HEAD must equal targetSha
      const headSha = await git.getHeadSha()
      if (headSha.toLowerCase() !== targetSha.toLowerCase()) {
        return {
          status: 'execution_error',
          reproduced: false,
          reason: `Checked-out HEAD commit (${headSha}) does not match targetSha (${targetSha}).`,
        }
      }
      activeWorkspace = reproWorkspace
    }
    targetWorkspace = activeWorkspace

    // Option E Hardened: Prepare workspace permissions with fail-closed semantics and non-owner isolation.
    // 1. Ensure targetWorkspace is a valid directory and capture its original mode and owner UID.
    // 2. Prepare node_modules FIRST (strictly validating filesystem object, verifying path containment,
    //    and pre-creating with mode 0777) while the host process still has original write permissions.
    // 3. Restrict workspace root permissions by clearing ALL write bits (owner, group, other) and ensuring
    //    read and search/execute access (mode 0555: r-xr-xr-x).
    let wsOwnerUid: number | undefined
    try {
      const wsStat = await fs.lstat(targetWorkspace)
      if (!wsStat.isDirectory()) {
        throw new Error(`Target workspace is not a directory: ${targetWorkspace}`)
      }
      wsOwnerUid = wsStat.uid
      originalWorkspaceMode = wsStat.mode & 0o777

      nodeModulesDir = path.join(targetWorkspace, 'node_modules')

      // Path containment check: verify node_modules is directly inside targetWorkspace
      const normalizedTarget = path.resolve(targetWorkspace)
      const normalizedNm = path.resolve(nodeModulesDir)
      if (
        normalizedNm !== path.join(normalizedTarget, 'node_modules') ||
        path.dirname(normalizedNm) !== normalizedTarget
      ) {
        throw new Error(`Invalid node_modules path outside target workspace: ${nodeModulesDir}`)
      }

      try {
        const nmStat = await fs.lstat(nodeModulesDir)
        if (nmStat.isSymbolicLink()) {
          throw new Error(`node_modules is a symbolic link: ${nodeModulesDir}`)
        }
        if (!nmStat.isDirectory()) {
          throw new Error(`node_modules exists but is not a directory: ${nodeModulesDir}`)
        }
        originalNodeModulesMode = nmStat.mode & 0o777
      } catch (err: unknown) {
        if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
          originalNodeModulesMode = null
        } else {
          throw err
        }
      }

      if (originalNodeModulesMode === null) {
        await fs.mkdir(nodeModulesDir, { recursive: true })
      }
      await fs.chmod(nodeModulesDir, 0o777)

      // Sanitize workspace root permissions:
      // Clear all write bits (owner 0200, group 0020, other 0002) and ensure read + execute (0555: r-xr-xr-x).
      // Regardless of whether original mode was 0700, 0755, 0775, or 0777, the effective root mode is 0555.
      const sanitizedWorkspaceMode = (originalWorkspaceMode & ~0o222) | 0o555
      await fs.chmod(targetWorkspace, sanitizedWorkspaceMode)
    } catch (permErr: unknown) {
      const errMsg = permErr instanceof Error ? permErr.message : String(permErr)
      options.logger?.warn?.('Failed to prepare reproduction workspace permissions', {
        runId: options.runId,
        findingId: options.finding.findingId,
        error: errMsg,
      })
      return {
        status: 'execution_error',
        reproduced: false,
        reason: `Failed to prepare reproduction workspace permissions: ${errMsg}`,
      }
    }

    // 3. Statically extract route contract from source file
    const contract = await extractRouteContract(
      options.finding.affectedFile,
      options.finding.affectedLine,
      targetWorkspace,
    )
    if (!contract) {
      return {
        status: 'inconclusive',
        reproduced: false,
        reason: 'Could not extract deterministic route contract from source file.',
      }
    }

    // 4. Discover legitimate resource under document root
    const legitimateResource = await discoverLegitimateResource(targetWorkspace, contract.docRoot)
    if (!legitimateResource) {
      return {
        status: 'inconclusive',
        reproduced: false,
        contract,
        reason: 'No legitimate test resource discovered under document root.',
      }
    }

    // 5. Calculate dynamic relative canary path
    const canaryNonce = crypto.randomBytes(16).toString('hex')
    const canaryFileName = `proof-${canaryNonce}.txt`
    const calculatedPath = calculateCanaryPath(contract.docRoot, canaryFileName)
    if (!calculatedPath) {
      return {
        status: 'inconclusive',
        reproduced: false,
        contract,
        reason: 'Could not calculate deterministic relative test path.',
      }
    }

    const canaryRelativePayload =
      contract.paramType === 'path'
        ? calculatedPath.rawRelative.replace(/\//g, '%2F')
        : calculatedPath.rawRelative

    // 6. Stage 1: Dependency Installation Container
    ephemeralCacheDir = await fs.mkdtemp(
      path.join(os.tmpdir(), `adamant-repro-cache-${options.runId}-`),
    )
    await fs.chmod(ephemeralCacheDir, 0o777)
    if (options.cacheDir) {
      try {
        await fs.cp(options.cacheDir, ephemeralCacheDir, { recursive: true, dereference: false })
      } catch {
        // Cache miss or safe fallback to cold install
      }
    }

    // In POSIX environments, if the host workspace owner matches the container execution UID,
    // the container process would possess owner privileges (rwx on 0755 root), enabling deletion
    // or modification of package.json. To strictly eliminate this same-UID vulnerability across both
    // host UID 1000 and CI host UID 1001 environments, the container process runs as an unprivileged UID
    // distinct from wsOwnerUid (defaulting to 10001:10001, or 10002:10002 if wsOwnerUid is 10001).
    const installUser = selectNonOwnerUser(wsOwnerUid)

    const installResult = await docker.run({
      runId: options.runId,
      workspacePath: targetWorkspace,
      // npm writes node_modules and the cache as installUser, which is never the worker's uid.
      // Without a permissive umask its 0755 directories could not be emptied by the host's
      // cleanup below, and every reproduction would leave a full install behind in the temp dir.
      command: 'umask 0000 && npm ci --ignore-scripts --no-audit --no-fund',
      network: 'bridge',
      timeoutMs: 120_000,
      cacheDir: ephemeralCacheDir,
      user: installUser,
      env: { HOME: '/tmp' },
    })

    if (!installResult.success) {
      return {
        status: 'execution_error',
        reproduced: false,
        contract,
        reason: `Dependency installation container failed: ${installResult.stderr || installResult.reason}`,
      }
    }

    // 7. Stage 2: Dual-Container Execution (Application + Probe Supervisor)
    const canaryToken = crypto.randomBytes(32).toString('hex')
    canaryHostDir = await fs.mkdtemp(path.join(os.tmpdir(), `adamant-canary-${options.runId}-`))
    const canaryHostFile = path.join(canaryHostDir, canaryFileName)
    await fs.writeFile(canaryHostFile, canaryToken, { mode: 0o444 })
    // Owner keeps rwx so a user-space bind-mount proxy (Docker Desktop) can stat the
    // directory; everyone else (the non-owner container user) gets execute-only and can
    // read the canary by exact name but never list the directory.
    await fs.chmod(canaryHostDir, CANARY_DIR_MODE)

    supervisorHostDir = await fs.mkdtemp(path.join(os.tmpdir(), `adamant-sup-${options.runId}-`))
    await fs.chmod(supervisorHostDir, 0o755)
    const supervisorScriptFile = path.join(supervisorHostDir, 'repro-supervisor.mjs')
    const supervisorScriptSource = generateSupervisorScript(contract, {
      canaryFileName,
      canaryRelativePayload,
      legitimateResource,
      canaryToken,
    })
    await fs.writeFile(supervisorScriptFile, supervisorScriptSource, { mode: 0o644 })

    const appContainerName = `adamant-app-${options.runId}-${Date.now()}`.replace(
      /[^a-zA-Z0-9_.-]/g,
      '_',
    )
    const supContainerName = `adamant-sup-${options.runId}-${Date.now()}`.replace(
      /[^a-zA-Z0-9_.-]/g,
      '_',
    )

    // Start Application Container (detached, network: none)
    const appRun = await docker.run({
      runId: options.runId,
      containerName: appContainerName,
      workspacePath: targetWorkspace,
      readOnlyWorkspace: true,
      network: 'none',
      detached: true,
      command: contract.startCommand || 'npm start',
      extraMounts: [{ hostPath: canaryHostDir, containerPath: '/adamant-canary', readonly: true }],
      timeoutMs: 30_000,
    })

    if (!appRun.success) {
      return {
        status: 'execution_error',
        reproduced: false,
        contract,
        reason: `Application container failed to start: ${appRun.stderr || appRun.reason}`,
      }
    }

    // Start Probe Supervisor Container (joining application container's network namespace)
    const supRun = await docker.run({
      runId: options.runId,
      containerName: supContainerName,
      workspacePath: supervisorHostDir,
      readOnlyWorkspace: true,
      networkContainer: appContainerName,
      extraMounts: [{ hostPath: canaryHostDir, containerPath: '/adamant-canary', readonly: true }],
      command: 'node repro-supervisor.mjs',
      timeoutMs: 30_000,
    })

    // 8. Parse structured supervisor results
    const startIdx = supRun.stdout.indexOf(HARNESS_RESULT_START)
    const endIdx = supRun.stdout.indexOf(HARNESS_RESULT_END)
    let parsedResult: {
      status?: string
      reason?: string
      evidence?: WorkerReproductionResult['evidence']
    } | null = null

    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const jsonText = supRun.stdout.slice(startIdx + HARNESS_RESULT_START.length, endIdx).trim()
      try {
        parsedResult = JSON.parse(jsonText)
      } catch {
        parsedResult = null
      }
    }

    let status: WorkerReproductionStatus = 'execution_error'
    let reproduced = false
    let reason: string | undefined
    let evidence: WorkerReproductionResult['evidence']

    if (parsedResult && parsedResult.status) {
      if (parsedResult.status === 'reproduced') {
        status = 'reproduced'
        reproduced = true
        evidence = parsedResult.evidence
      } else if (parsedResult.status === 'not_reproduced') {
        status = 'not_reproduced'
        reproduced = false
        reason = parsedResult.reason
        evidence = parsedResult.evidence
      } else if (parsedResult.status === 'inconclusive') {
        status = 'inconclusive'
        reproduced = false
        reason = parsedResult.reason
        evidence = parsedResult.evidence
      } else {
        status = 'execution_error'
        reproduced = false
        reason = parsedResult.reason || 'Supervisor reported error'
      }
    } else {
      if (supRun.timedOut) {
        status = 'inconclusive'
        reason = 'Probe supervisor timed out.'
      } else {
        status = 'execution_error'
        reason = `Probe supervisor did not emit structured result: ${supRun.stderr || supRun.stdout}`
      }
    }

    // 9. Finding Lifecycle Transition
    if (options.securityStore) {
      if (status === 'reproduced') {
        await options.securityStore.markFindingStatus(options.finding.findingId, 'reproduced')
      } else {
        await options.securityStore.markFindingStatus(options.finding.findingId, 'open')
      }
    }

    return {
      status,
      reproduced,
      contract,
      ...(reason ? { reason } : {}),
      ...(evidence ? { evidence } : {}),
      ...(supRun.stdout ? { serverLogs: supRun.stdout.slice(-16000) } : {}),
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    if (options.securityStore) {
      await options.securityStore
        .markFindingStatus(options.finding.findingId, 'open')
        .catch((statusErr: unknown) => {
          logFindingStatusError(options.logger, {
            runId: options.runId,
            findingId: options.finding.findingId,
            targetStatus: 'open',
            error: statusErr,
          })
        })
    }
    return {
      status: 'execution_error',
      reproduced: false,
      reason: `Unexpected error during reproduction check: ${errorMsg}`,
      error: errorMsg,
    }
  } finally {
    // Guaranteed cleanup and permission restoration with structured logging
    if (originalWorkspaceMode !== null && targetWorkspace && targetWorkspace !== reproWorkspace) {
      await fs.chmod(targetWorkspace, originalWorkspaceMode).catch((err: unknown) => {
        options.logger?.warn?.('Failed to restore workspace permissions', {
          runId: options.runId,
          targetWorkspace,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    if (nodeModulesDir && targetWorkspace && targetWorkspace !== reproWorkspace) {
      if (originalNodeModulesMode !== null) {
        await fs.chmod(nodeModulesDir, originalNodeModulesMode).catch((err: unknown) => {
          options.logger?.warn?.('Failed to restore node_modules permissions', {
            runId: options.runId,
            nodeModulesDir,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      } else {
        await fs.rm(nodeModulesDir, { recursive: true, force: true }).catch((err: unknown) => {
          options.logger?.warn?.('Failed to remove newly created node_modules directory', {
            runId: options.runId,
            nodeModulesDir,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
    }
    if (canaryHostDir) {
      await fs.chmod(canaryHostDir, 0o700).catch(() => {})
      await fs.rm(canaryHostDir, { recursive: true, force: true }).catch((err: unknown) => {
        options.logger?.warn?.('Failed to remove canary host directory', {
          runId: options.runId,
          canaryHostDir,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    if (supervisorHostDir) {
      await fs.rm(supervisorHostDir, { recursive: true, force: true }).catch((err: unknown) => {
        options.logger?.warn?.('Failed to remove supervisor host directory', {
          runId: options.runId,
          supervisorHostDir,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    if (ephemeralCacheDir) {
      await fs.rm(ephemeralCacheDir, { recursive: true, force: true }).catch((err: unknown) => {
        options.logger?.warn?.('Failed to remove ephemeral cache directory', {
          runId: options.runId,
          ephemeralCacheDir,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    if (reproWorkspace) {
      await fs.chmod(reproWorkspace, 0o700).catch(() => {})
      await git?.cleanup().catch(() => {})
      await fs.rm(reproWorkspace, { recursive: true, force: true }).catch((err: unknown) => {
        options.logger?.warn?.('Failed to remove disposable reproduction workspace', {
          runId: options.runId,
          reproWorkspace,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    await docker.removeRunContainers?.(options.runId).catch((err: unknown) => {
      options.logger?.warn?.('Failed to remove run containers', {
        runId: options.runId,
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }
}

// ---------------------------------------------------------------------------
// Patched Workspace Oracle & Reproduction Evidence Formatter (Stage 1)
// ---------------------------------------------------------------------------

/**
 * Formats structured reproduction evidence into a sanitized summary suitable for LLM prompts.
 * Strictly omits raw canary secrets, tokens, and nonces.
 */
export function formatReproductionEvidence(result: WorkerReproductionResult): string {
  if (result.status !== 'reproduced' || !result.contract) {
    return `Vulnerability Reproduction: ${result.status}${result.reason ? ` (${result.reason})` : ''}`
  }
  return [
    '=== Vulnerability Reproduction Evidence (Verified Active) ===',
    '- Vulnerability Type: CWE-22 (Path Traversal)',
    `- Framework: ${result.contract.framework}`,
    `- Vulnerable Route: ${result.contract.path} (GET)`,
    `- Vulnerable Parameter: ${result.contract.paramName} (${result.contract.paramType})`,
    `- Document Root: ${result.contract.docRoot}`,
    '- Baseline Behavior: Normal traffic responded HTTP 200',
    '- Exploit Behavior: Traversal probe successfully escaped document root and accessed sensitive files',
    'Requirement: Ensure the parameter is sanitized using path.resolve() and contained within document root using path.relative().',
  ].join('\n')
}

export interface PatchedWorkspaceOracleOptions {
  readonly runId: string
  readonly finding: {
    readonly findingId: string
    readonly cweId?: string | null | undefined
    readonly advisoryId?: string | undefined
    readonly affectedFile: string
    readonly affectedLine?: number | undefined
    readonly targetSha?: string | undefined
  }
  readonly workspacePath: string
  readonly docker?:
    | (Pick<DockerSandbox, 'run' | 'unavailable' | 'removeRunContainers'> &
        Partial<Pick<DockerSandbox, 'containerState'>>)
    | undefined
  readonly logger?:
    | {
        info?: ((message: string, meta?: Record<string, unknown>) => void) | undefined
        warn?: ((message: string, meta?: Record<string, unknown>) => void) | undefined
        error?: ((message: string, meta?: Record<string, unknown>) => void) | undefined
      }
    | undefined
}

/**
 * Executes the authoritative dual-container security oracle on a patched candidate worktree.
 * Evaluates whether the candidate successfully neutralizes path traversal (CWE-22) without breaking
 * legitimate resources or endpoint baseline functionality.
 */
export async function runPatchedWorkspaceOracle(
  options: PatchedWorkspaceOracleOptions,
): Promise<WorkerReproductionResult> {
  const docker = options.docker ?? new DockerSandbox()
  const targetWorkspace = path.resolve(options.workspacePath)

  let canaryHostDir: string | null = null
  let supervisorHostDir: string | null = null
  let originalWorkspaceMode: number | null = null
  let nodeModulesDir: string | null = null
  let originalNodeModulesMode: number | null = null
  const cleanupFailures: string[] = []
  let result: WorkerReproductionResult | null = null

  try {
    // 1. Verify Docker availability
    const unavailableReason = await docker.unavailable?.()
    if (unavailableReason) {
      result = {
        status: 'execution_error',
        reproduced: false,
        reason: unavailableReason,
      }
      return result
    }

    // 2. Prepare workspace permissions with Option E non-owner isolation
    let wsOwnerUid: number | undefined
    try {
      const wsStat = await fs.lstat(targetWorkspace)
      if (!wsStat.isDirectory()) {
        throw new Error(`Target workspace is not a directory: ${targetWorkspace}`)
      }
      wsOwnerUid = wsStat.uid
      originalWorkspaceMode = wsStat.mode & 0o777

      nodeModulesDir = path.join(targetWorkspace, 'node_modules')
      try {
        const nmStat = await fs.lstat(nodeModulesDir)
        if (nmStat.isDirectory() && !nmStat.isSymbolicLink()) {
          originalNodeModulesMode = nmStat.mode & 0o777
        }
      } catch {
        originalNodeModulesMode = null
      }

      // Sanitize workspace root permissions:
      // Clear write bits (0222) and ensure read + execute (0555).
      const sanitizedWorkspaceMode = (originalWorkspaceMode & ~0o222) | 0o555
      await fs.chmod(targetWorkspace, sanitizedWorkspaceMode)
    } catch (permErr: unknown) {
      const errMsg = permErr instanceof Error ? permErr.message : String(permErr)
      options.logger?.warn?.('Failed to prepare patched workspace permissions', {
        runId: options.runId,
        findingId: options.finding.findingId,
        error: errMsg,
      })
      result = {
        status: 'execution_error',
        reproduced: false,
        reason: `Failed to prepare patched workspace permissions: ${errMsg}`,
      }
      return result
    }

    // 3. Statically extract route contract from source file
    const contract = await extractRouteContract(
      options.finding.affectedFile,
      options.finding.affectedLine,
      targetWorkspace,
    )
    if (!contract) {
      result = {
        status: 'inconclusive',
        reproduced: false,
        reason: 'Could not extract deterministic route contract from source file.',
      }
      return result
    }

    // 4. Discover legitimate resource under document root
    const legitimateResource = await discoverLegitimateResource(targetWorkspace, contract.docRoot)
    if (!legitimateResource) {
      result = {
        status: 'inconclusive',
        reproduced: false,
        contract,
        reason: 'No legitimate test resource discovered under document root.',
      }
      return result
    }

    // 5. Calculate dynamic relative canary path
    const canaryNonce = crypto.randomBytes(16).toString('hex')
    const canaryFileName = `proof-${canaryNonce}.txt`
    const calculatedPath = calculateCanaryPath(contract.docRoot, canaryFileName)
    if (!calculatedPath) {
      result = {
        status: 'inconclusive',
        reproduced: false,
        contract,
        reason: 'Could not calculate deterministic relative test path.',
      }
      return result
    }

    const canaryRelativePayload =
      contract.paramType === 'path'
        ? calculatedPath.rawRelative.replace(/\//g, '%2F')
        : calculatedPath.rawRelative

    // 6. Stage Canary and Supervisor Script in Temp Directories
    const canaryToken = crypto.randomBytes(32).toString('hex')
    canaryHostDir = await fs.mkdtemp(path.join(os.tmpdir(), `adamant-canary-${options.runId}-`))
    const canaryHostFile = path.join(canaryHostDir, canaryFileName)
    await fs.writeFile(canaryHostFile, canaryToken, { mode: 0o444 })
    await fs.chmod(canaryHostDir, CANARY_DIR_MODE)

    supervisorHostDir = await fs.mkdtemp(path.join(os.tmpdir(), `adamant-sup-${options.runId}-`))
    await fs.chmod(supervisorHostDir, 0o755)
    const supervisorScriptFile = path.join(supervisorHostDir, 'repro-supervisor.mjs')
    const supervisorScriptSource = generateSupervisorScript(contract, {
      canaryFileName,
      canaryRelativePayload,
      legitimateResource,
      canaryToken,
    })
    await fs.writeFile(supervisorScriptFile, supervisorScriptSource, { mode: 0o644 })

    const appContainerName = `adamant-app-${options.runId}-${Date.now()}`.replace(
      /[^a-zA-Z0-9_.-]/g,
      '_',
    )
    const supContainerName = `adamant-sup-${options.runId}-${Date.now()}`.replace(
      /[^a-zA-Z0-9_.-]/g,
      '_',
    )

    // Option E User
    const appUser = selectNonOwnerUser(wsOwnerUid)

    // 7. Start Application Container (detached, network: none, readOnlyWorkspace: true)
    const appRun = await docker.run({
      runId: options.runId,
      containerName: appContainerName,
      workspacePath: targetWorkspace,
      readOnlyWorkspace: true,
      network: 'none',
      detached: true,
      user: appUser,
      command: contract.startCommand || 'npm start',
      extraMounts: [{ hostPath: canaryHostDir, containerPath: '/adamant-canary', readonly: true }],
      timeoutMs: 30_000,
    })

    if (!appRun.success) {
      if (appRun.reason === 'INFRA_FAILURE' || appRun.error) {
        result = {
          status: 'execution_error',
          reproduced: false,
          contract,
          reason: `Application container failed to start due to infrastructure error: ${appRun.stderr || appRun.reason || appRun.error}`,
        }
        return result
      }
      result = {
        status: 'inconclusive',
        reproduced: false,
        contract,
        reason: `Application container failed to start: ${appRun.stderr || appRun.reason}`,
      }
      return result
    }

    // 8. Start Probe Supervisor Container (joining application container's network namespace)
    const supRun = await docker.run({
      runId: options.runId,
      containerName: supContainerName,
      workspacePath: supervisorHostDir,
      readOnlyWorkspace: true,
      networkContainer: appContainerName,
      extraMounts: [{ hostPath: canaryHostDir, containerPath: '/adamant-canary', readonly: true }],
      command: 'node repro-supervisor.mjs',
      timeoutMs: 30_000,
    })

    // 9. Parse structured supervisor results
    const startIdx = supRun.stdout.indexOf(HARNESS_RESULT_START)
    const endIdx = supRun.stdout.indexOf(HARNESS_RESULT_END)
    let parsedResult: {
      status?: string
      reason?: string
      evidence?: WorkerReproductionResult['evidence']
    } | null = null

    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const jsonText = supRun.stdout.slice(startIdx + HARNESS_RESULT_START.length, endIdx).trim()
      try {
        parsedResult = JSON.parse(jsonText)
      } catch {
        parsedResult = null
      }
    }

    let status: WorkerReproductionStatus = 'execution_error'
    let reproduced = false
    let reason: string | undefined
    let evidence: WorkerReproductionResult['evidence']

    if (parsedResult && parsedResult.status) {
      if (parsedResult.status === 'reproduced') {
        status = 'reproduced'
        reproduced = true
        evidence = parsedResult.evidence
      } else if (parsedResult.status === 'not_reproduced') {
        status = 'not_reproduced'
        reproduced = false
        reason = parsedResult.reason
        evidence = parsedResult.evidence
      } else if (parsedResult.status === 'inconclusive') {
        status = 'inconclusive'
        reproduced = false
        reason = parsedResult.reason
        evidence = parsedResult.evidence
      } else {
        status = 'execution_error'
        reproduced = false
        reason = parsedResult.reason || 'Supervisor reported error'
      }
    } else {
      if (supRun.timedOut) {
        status = 'inconclusive'
        reason = 'Probe supervisor timed out.'
      } else {
        // A candidate that crashes on start can exit before the probe container
        // joins its network namespace; Docker then refuses the probe outright.
        // That is the candidate failing to start, not the oracle breaking.
        const appState = await docker.containerState?.(appContainerName).catch(() => null)
        const appExited = appState
          ? !appState.running
          : /non[- ]running container/i.test(supRun.stderr)
        if (appExited) {
          status = 'inconclusive'
          reason =
            `Application container failed to start: it exited` +
            (appState?.exitCode != null ? ` with code ${appState.exitCode}` : '') +
            ' before the probe could run.'
        } else {
          status = 'execution_error'
          reason = `Probe supervisor did not emit structured result: ${supRun.stderr || supRun.stdout}`
        }
      }
    }

    result = {
      status,
      reproduced,
      contract,
      ...(reason ? { reason } : {}),
      ...(evidence ? { evidence } : {}),
      ...(supRun.stdout ? { serverLogs: supRun.stdout.slice(-16000) } : {}),
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    result = {
      status: 'execution_error',
      reproduced: false,
      reason: `Unexpected error during oracle evaluation: ${errorMsg}`,
      error: errorMsg,
    }
  } finally {
    // Guaranteed cleanup and original permission restoration
    if (originalWorkspaceMode !== null && targetWorkspace) {
      await fs.chmod(targetWorkspace, originalWorkspaceMode).catch((err: unknown) => {
        cleanupFailures.push(
          `Failed to restore workspace permissions: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    }
    if (originalNodeModulesMode !== null && nodeModulesDir) {
      await fs.chmod(nodeModulesDir, originalNodeModulesMode).catch((err: unknown) => {
        cleanupFailures.push(
          `Failed to restore node_modules permissions: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    }
    if (canaryHostDir) {
      await fs.chmod(canaryHostDir, 0o700).catch(() => {})
      await fs.rm(canaryHostDir, { recursive: true, force: true }).catch((err: unknown) => {
        cleanupFailures.push(
          `Failed to remove canary directory: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    }
    if (supervisorHostDir) {
      await fs.rm(supervisorHostDir, { recursive: true, force: true }).catch((err: unknown) => {
        cleanupFailures.push(
          `Failed to remove supervisor directory: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    }
    try {
      await docker.removeRunContainers?.(options.runId)
    } catch (err: unknown) {
      cleanupFailures.push(
        `Failed to remove run containers: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    if (cleanupFailures.length > 0) {
      options.logger?.warn?.('Oracle cleanup encountered failures', {
        runId: options.runId,
        failures: cleanupFailures,
      })
      // Do not report candidate as successfully validated if cleanup failed
      if (result && result.status === 'not_reproduced') {
        result = {
          status: 'execution_error',
          reproduced: false,
          reason: `Oracle container cleanup failed: ${cleanupFailures.join('; ')}`,
        }
      }
    }
  }
  if (!result) {
    return {
      status: 'execution_error',
      reproduced: false,
      reason: 'Oracle completed without returning an execution result',
    }
  }
  return result
}
