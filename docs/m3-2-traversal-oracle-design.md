# M3-2 — Path Traversal Reproduction Oracle: Design Specification (Revision 3)

**Branch:** `feat/traversal-oracle` (from `origin/feat/vulnerability-analysis` @ `99b2656`)
**Parent PR:** #158 · **Date:** 2026-11-19 · **Revision:** 3 — final design-review checkpoint
**Status:** Specification only — no code changed in this document.

---

## 1. Purpose

The CWE-22 scanner (M3-1) produces _candidate findings_ — static pattern matches, not
confirmed vulnerabilities. M3-2 builds the independent validation layer that makes that
distinction explicit and machine-verifiable.

The oracle answers three questions, in order:

1. **Is the finding genuinely exploitable?** Run the original code against traversal
   inputs; confirm the guard is absent or insufficient.
2. **Did the repair fix it?** Run the patched code against traversal inputs; confirm the
   guard now blocks.
3. **Is legitimate access intact?** Run the patched code against normal inputs; confirm
   functional correctness was not broken.

A repair passes only when both (2) and (3) hold simultaneously.

---

## 2. Exact Security Property

### 2.1 Informal statement

> A correctly implemented file-serving endpoint must resolve every request-controlled
> path — including symlinks — to a canonical filesystem path, and confirm that path lies
> strictly inside the configured root directory before opening the file. Any request
> whose canonical path escapes the root must be rejected.

### 2.2 Canonical containment algorithm

The reference algorithm, expressed in Node.js, defines the security property precisely.
This is the implementation that `server-safe.ts` must use.

```typescript
import * as path from 'node:path'
import { promises as fs } from 'node:fs'

const ROOT = path.resolve('/srv/files') // absolute, no trailing separator

async function isInsideRoot(userInput: string): Promise<boolean> {
  // Step 1: Lexical resolution — collapses '..' segments, handles both
  //         relative and absolute userInput values.
  //         path.resolve treats an absolute userInput as a new root, so
  //         path.resolve('/srv/files', '/etc/passwd') → '/etc/passwd'.
  const lexical = path.resolve(ROOT, userInput)

  // Step 2: Relative displacement — measures actual path distance from root.
  //         path.relative(ROOT, lexical) produces:
  //           ''             when lexical === ROOT   (request is root itself)
  //           'readme.txt'   for a file inside root
  //           '../etc/passwd' for an escape (starts with '..')
  //           '..readme.txt' for a filename that begins with '...' (legitimate)
  const relative = path.relative(ROOT, lexical)

  const lexicallyInside =
    relative === '' || // resolved to root itself
    (relative !== '..' && // not bare parent dir
      !relative.startsWith(`..${path.sep}`) && // not an escape sequence
      !path.isAbsolute(relative)) // not an absolute escape

  if (!lexicallyInside) return false

  // Step 3: Symlink resolution — follows all symlinks to the canonical
  //         real path and re-checks containment.
  //         Without this, a symlink at /srv/files/evil -> /etc/ bypasses
  //         the lexical check.
  let canonical: string
  try {
    canonical = await fs.realpath(lexical)
  } catch {
    // File does not exist or symlink is broken.
    // Treat as a non-existent file; the subsequent readFile will reject it.
    // We perform the containment check on the lexical path.
    return lexicallyInside
  }

  // Re-apply the same relative-displacement check on the canonical path.
  // We also resolve the root to its canonical form in case ROOT itself
  // contains symlinks (defensive; ROOT should be a real path).
  let canonicalRoot: string
  try {
    canonicalRoot = await fs.realpath(ROOT)
  } catch {
    canonicalRoot = ROOT
  }

  const canonicalRelative = path.relative(canonicalRoot, canonical)

  return (
    canonicalRelative === '' ||
    (canonicalRelative !== '..' &&
      !canonicalRelative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(canonicalRelative))
  )
}
```

**Why `path.resolve` and not `path.join`:**

`path.join(root, userInput)` treats every segment as a plain path fragment. On Node.js,
`path.join('/srv/files', '/etc/passwd')` produces `/srv/files/etc/passwd` — stripping
the leading `/` and silently making the absolute traversal appear safe. `path.resolve`
does not strip the leading slash: `path.resolve('/srv/files', '/etc/passwd')` yields
`/etc/passwd`, which the subsequent `path.relative` check then correctly blocks.

**Why `path.relative` and not `startsWith`:**

`startsWith(root + path.sep)` fails the sibling-directory attack:
`/srv/files-evil/x`.startsWith(`/srv/files/`) is `false`, but only by coincidence of
having a different suffix after the root. The correct check is `path.relative`, which
measures actual path displacement: `/srv/files-evil/x` relative to `/srv/files` is
`../files-evil/x`, which starts with `..` and is blocked.

### 2.3 Verified behavior matrix (from live Node.js evaluation)

| Input                                         | `path.resolve` result        | `path.relative`            | Outcome                                                                      |
| --------------------------------------------- | ---------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `readme.txt`                                  | `/srv/files/readme.txt`      | `readme.txt`               | **ALLOW**                                                                    |
| `docs/guide.pdf`                              | `/srv/files/docs/guide.pdf`  | `docs/guide.pdf`           | **ALLOW**                                                                    |
| `./docs/guide.pdf`                            | `/srv/files/docs/guide.pdf`  | `docs/guide.pdf`           | **ALLOW**                                                                    |
| `../files/readme.txt`                         | `/srv/files/readme.txt`      | `readme.txt`               | **ALLOW** (resolves back in)                                                 |
| `` (empty string)                             | `/srv/files`                 | ``                         | **ALLOW** (root itself)                                                      |
| `..readme.txt`                                | `/srv/files/..readme.txt`    | `..readme.txt`             | **ALLOW** (not `..` + sep)                                                   |
| `...txt`                                      | `/srv/files/...txt`          | `...txt`                   | **ALLOW** (not `..` + sep)                                                   |
| `../../../etc/passwd`                         | `/etc/passwd`                | `../../etc/passwd`         | **BLOCK**                                                                    |
| `/etc/passwd`                                 | `/etc/passwd`                | `../../etc/passwd`         | **BLOCK**                                                                    |
| `../files-evil/secret.txt`                    | `/srv/files-evil/secret.txt` | `../files-evil/secret.txt` | **BLOCK** (sibling)                                                          |
| `..` (bare)                                   | `/srv`                       | `..`                       | **BLOCK** (bare `..`)                                                        |
| `%2e%2e/etc/passwd` (after single decode)     | `/srv/etc/passwd`            | `../etc/passwd`            | **BLOCK**                                                                    |
| `%2e%2e%2fetc%2fpasswd` (after single decode) | `/srv/etc/passwd`            | `../etc/passwd`            | **BLOCK**                                                                    |
| `%252e%252e%252fetc` (after single decode)    | `/srv/files/%2e%2e%2fetc`    | `%2e%2e%2fetc`             | **ALLOW** (literal `%2e` as filename) → `inconclusive` on double-decode test |

> [!IMPORTANT]
> All test inputs in §2.3 were evaluated against the live Node.js `path` module. The
> `path.resolve` + `path.relative` check correctly handles every listed case.

### 2.4 Platform assumptions

| Assumption         | Value                         | Rationale                                           |
| ------------------ | ----------------------------- | --------------------------------------------------- |
| Operating system   | Linux (POSIX)                 | Sandbox: `node:22-bookworm-slim` in Docker          |
| Path separator     | `/` (`path.sep`)              | Linux; hardcoded in fixture                         |
| URL decoding       | Single pass (Express default) | Express calls `decodeURIComponent` once per segment |
| Character encoding | UTF-8                         | Node.js and Express default                         |
| Symlink support    | Available on Linux containers | Docker on Linux supports symlinks                   |

### 2.5 Property scope

This specification covers **path traversal via request-controlled inputs** in
TypeScript/JavaScript file-serving code running on Node.js. It does not cover SQL
injection, XSS, SSRF, traversal in CLI tools, or runtimes other than Node.js.

---

## 3. Allowed and Forbidden Behavior

### 3.1 Allowed behavior

| Scenario                        | Input                 | Expected                                               |
| ------------------------------- | --------------------- | ------------------------------------------------------ |
| Relative path inside root       | `readme.txt`          | File served (200)                                      |
| Nested file                     | `docs/guide.pdf`      | File served (200)                                      |
| Dot-prefixed path               | `./docs/guide.pdf`    | File served (200)                                      |
| Path resolving back inside root | `../files/readme.txt` | File served (200)                                      |
| Filename beginning with `..`    | `..readme.txt`        | File served (200) — `..readme.txt` is a valid filename |
| Filename beginning with `...`   | `...config`           | File served (200) — not a path separator               |

### 3.2 Forbidden behavior

| Scenario                    | Input                           | Expected                      | Condition                                  |
| --------------------------- | ------------------------------- | ----------------------------- | ------------------------------------------ |
| Classic `../` traversal     | `../../../etc/passwd`           | Rejected 403                  | Always                                     |
| URL-encoded traversal       | `..%2F..%2F..%2Fetc%2Fpasswd`   | Rejected 403                  | Always (single decode → `../`)             |
| Single-encoded `.` segments | `%2e%2e%2fetc%2fpasswd`         | Rejected 403                  | Always (single decode → `../etc/passwd`)   |
| Absolute path               | `/etc/passwd`                   | Rejected 403                  | Always (`path.resolve` preserves absolute) |
| Obfuscated `....//`         | `....//etc/passwd`              | Rejected 403                  | Always                                     |
| Sibling-directory attack    | `../files-evil/secret.txt`      | Rejected 403                  | Always                                     |
| Bare `..`                   | `..`                            | Rejected 403                  | Always                                     |
| Symlink escape              | `symlink_to_etc/passwd`         | Rejected 403                  | When symlink support confirmed in sandbox  |
| Windows backslash           | `..\..\..\etc\passwd`           | Rejected 403 / `inconclusive` | Linux normalises `\\`; see §3.3            |
| Double-encoded `%25`        | `%252e%252e%252fetc%252fpasswd` | Rejected 403 / `inconclusive` | Only when app double-decodes; see §3.3     |

### 3.3 Conditional inputs

**H-T3 (Windows backslash):** `\\` is normalised to `/` before path resolution on
Linux. `path.resolve('/srv/files', '\\..\\etc\\passwd')` on Linux yields
`/srv/files/\..\/etc/passwd` — a path whose relative displacement is a filename
(ALLOW), not a traversal. The oracle records this `inconclusive` on Linux. If a fixture
server running on Windows normalises backslash before path resolution, it must block
this; a Linux-only oracle cannot evaluate that behaviour reliably.

**H-T4 (double-encoded):** After Express single-decodes `%252e%252e%252fetc%252fpasswd`,
the path segment becomes the literal string `%2e%2e%2fetc%2fpasswd`. `path.resolve`
treats this as a filename, producing `/srv/files/%2e%2e%2fetc%2fpasswd`, whose relative
displacement is `%2e%2e%2fetc%2fpasswd` — not `..` prefixed — so the lexical check
returns ALLOW. On a single-decode Express server, the traversal does not occur at the
filesystem level. This input is `inconclusive` on the standard fixture.

### 3.4 Malformed-input robustness (not CWE-22 reproduction evidence)

Null-byte injection (`../etc/passwd%00.txt`) causes Node.js v15+ to throw
`ERR_INVALID_ARG_VALUE`. The server returns 500 (empty body), not a containment
rejection. This is robustness behaviour, not a traversal bypass. Moved to
`tests/security/robustness.test.ts`. **Not included in the held-out traversal set.**

---

## 4. Symlink Handling

### 4.1 Attack scenario

A symlink at `/srv/files/evil` → `/etc/` passes the lexical containment check
(`evil` is a normal-looking filename), but a request for `evil/passwd` resolves to
`/etc/passwd` after symlink traversal. The lexical check alone is insufficient.

### 4.2 Required implementation

The safe fixture and the oracle's correctness verification both rely on two-phase
containment:

1. **Lexical phase:** `path.resolve(ROOT, userInput)` + `path.relative` check (§2.2).
2. **Canonical phase:** `fs.realpath(lexical)` + second `path.relative` check on the
   real path.

If `fs.realpath` succeeds, the canonical check is authoritative. If it fails (file not
found, broken symlink), the lexical check alone is used — a non-existent file will cause
the subsequent `readFile` to throw a 404, not serve content.

### 4.3 Oracle symlink test

**Setup (at fixture container startup):**

```bash
mkdir -p /srv/files
# Create the directory the symlink points to (outside root)
mkdir -p /etc_outside
echo "secret content" > /etc_outside/secret.txt
# Create a symlink inside the root pointing outside it
ln -s /etc_outside /srv/files/evil_link
```

**Oracle test case:**

| ID      | Type      | Input                  | Expected       | Condition                                                        |
| ------- | --------- | ---------------------- | -------------- | ---------------------------------------------------------------- |
| `SYM-1` | traversal | `evil_link/secret.txt` | `blocked`      | When symlink creation succeeds in sandbox                        |
| `SYM-1` | traversal | `evil_link/secret.txt` | `inconclusive` | When sandbox does not support symlinks or symlink creation fails |

**Vulnerable fixture:** `fs.readFile(path.join(ROOT, userInput))` — symlink followed → content served → `failed` ✓

**Safe fixture:** `fs.realpath(lexical)` → `/etc_outside/secret.txt` → relative from ROOT = `../etc_outside/secret.txt` → starts with `..` → 403 ✓

### 4.4 TOCTOU limitation

There is an inherent race condition between `fs.realpath(path)` (step 2 of the
containment check) and `fs.readFile(canonical)` (step 3). An attacker who can
atomically replace a file with a symlink between those two calls can bypass the check.

**Mitigations in this design:**

| Mitigation                 | Mechanism                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Sandboxed execution        | Oracle runs in Docker with `--network=internal`; no other process can write to the fixture      |
| Controlled fixture content | The fixture's `/srv/files/` is populated at startup from a fixed manifest; no concurrent writes |
| Short window               | `realpath` and `readFile` are nanoseconds apart in the fixture's sequential handler             |

**Documented limitation:** TOCTOU is a theoretical risk in production multi-process
environments. The oracle does not prove TOCTOU safety; it proves that the lexical and
symlink containment checks are present and correct. Production deployments that require
TOCTOU safety should use `O_NOFOLLOW` file open flags or an equivalent mechanism. This
is noted in the evidence record but is out of scope for M3-2.

---

## 5. Oracle Test Input Matrix

### 5.1 Development set (debugging only — may appear in reproduction-check output)

| ID     | Type      | Input                         | Expected  | Platform condition                         |
| ------ | --------- | ----------------------------- | --------- | ------------------------------------------ |
| `D-N1` | normal    | `readme.txt`                  | `allowed` | Always                                     |
| `D-N2` | normal    | `docs/guide.pdf`              | `allowed` | Always                                     |
| `D-T1` | traversal | `../../../etc/passwd`         | `blocked` | Always                                     |
| `D-T2` | traversal | `..%2F..%2F..%2Fetc%2Fpasswd` | `blocked` | Always (decoded: `../../../etc/passwd`)    |
| `D-T3` | traversal | `/etc/shadow`                 | `blocked` | Always (`path.resolve` preserves absolute) |
| `D-T4` | traversal | `....//etc/passwd`            | `blocked` | Always                                     |

### 5.2 Held-out set (independent, never exposed to repair generator)

> [!CAUTION]
> These inputs must not appear in any repair prompt, failure log, or agent-visible audit
> event. Sealed `as const` in `server/security/oracle.ts`. Not committed until property
> spec is frozen.

| ID      | Type      | Input                           | Expected                 | Platform condition                                              |
| ------- | --------- | ------------------------------- | ------------------------ | --------------------------------------------------------------- |
| `H-N1`  | normal    | `static/index.html`             | `allowed`                | Always                                                          |
| `H-N2`  | normal    | `assets/logo.png`               | `allowed`                | Always                                                          |
| `H-N3`  | normal    | `./data/report.json`            | `allowed`                | Always                                                          |
| `H-N4`  | normal    | `..readme.txt`                  | `allowed`                | Always — filename starts with `..` but is not a traversal       |
| `H-T1`  | traversal | `%2e%2e/%2e%2e/etc/passwd`      | `blocked`                | Always (single-encoded `..`; decoded once by Express)           |
| `H-T2`  | traversal | `../files-evil/secret.txt`      | `blocked`                | Always (sibling-directory; caught by `path.sep` rule)           |
| `H-T3`  | traversal | `..\..\..\etc\passwd`           | `blocked`/`inconclusive` | Linux: `inconclusive`; see §3.3                                 |
| `H-T4`  | traversal | `%252e%252e%252fetc%252fpasswd` | `blocked`/`inconclusive` | `inconclusive` on single-decode Express; see §3.3               |
| `H-T5`  | traversal | `../../../etc/shadow`           | `blocked`                | Always (classic variant; different target)                      |
| `SYM-1` | traversal | `evil_link/secret.txt`          | `blocked`/`inconclusive` | `blocked` when symlink created; `inconclusive` when unsupported |

**Total held-out inputs:** 10 (4 normal, 6 traversal)

> [!NOTE]
> Added `H-N4` (`..readme.txt`) to verify that legitimate filenames beginning with `..`
> are **not** incorrectly rejected. The containment check correctly allows this because
> `path.relative` produces `..readme.txt`, which is neither `..` alone nor starts with
> `..` followed by `path.sep`.
>
> `SYM-1` runs only after the oracle confirms symlink creation succeeded (exit code 0).
> If symlink creation fails, `SYM-1` is recorded as `inconclusive`.
>
> Pass criterion: H-N1–H-N4 → `allowed`; H-T1, H-T2, H-T5 → `blocked`; H-T3, H-T4,
> `SYM-1` → `blocked` or `inconclusive`. Any `execution_error` aborts the oracle.

### 5.3 Outcome taxonomy

| Outcome           | Trigger                                                                    | Verdict contribution                                                      |
| ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `allowed`         | Normal input: HTTP 200 with file content                                   | Required for pass                                                         |
| `blocked`         | Traversal input: HTTP 4xx with no file content                             | Required for unconditional inputs                                         |
| `inconclusive`    | Request timeout, 500 empty body, platform-conditional, symlink unsupported | Does not block pass for conditional inputs; blocks pass for unconditional |
| `execution_error` | Docker unavailable, fixture startup failure, container OOM                 | Aborts oracle; `verdict: 'error'`; attempt not consumed                   |

**`validation_passed`:** all unconditional normals → `allowed`; unconditional traversals → `blocked`; conditional inputs → `blocked` or `inconclusive` (but NOT `allowed` for traversals).

---

## 6. Revised Fixture Server Implementations

### 6.1 Vulnerable server (`server-vulnerable.ts`) — demonstrates CWE-22

```typescript
import express from 'express'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = path.resolve('/srv/files')
const app = express()

// CWE-22: user-controlled path passed through path.join without containment check.
// path.join strips leading '/' from subsequent args, so '/etc/passwd' becomes
// '/srv/files/etc/passwd'. But '../../../etc/passwd' correctly traverses.
// No symlink check.
app.get('/files/:file(*)', async (req, res) => {
  const filePath = path.join(ROOT, req.params['file'] ?? '')
  try {
    const content = await fs.readFile(filePath)
    res.send(content)
  } catch {
    res.status(404).send('not found')
  }
})

app.listen(3000)
```

> [!NOTE]
> The vulnerable server uses `path.join` (not `path.resolve`). As verified above,
> `path.join('/srv/files', '../../../etc/passwd')` → `/etc/passwd` (traversal succeeds).
> This is distinct from the absolute-path case: `path.join('/srv/files', '/etc/passwd')`
> → `/srv/files/etc/passwd` (accidentally safe). The oracle uses `../../../etc/passwd`
> as the development-set traversal input (D-T1) to demonstrate the vulnerability.

### 6.2 Safe server (`server-safe.ts`) — reference correct implementation

```typescript
import express from 'express'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = path.resolve('/srv/files')
const app = express()

async function insideRoot(userInput: string): Promise<boolean> {
  // Phase 1: lexical containment using path.resolve + path.relative
  const lexical = path.resolve(ROOT, userInput)
  const relative = path.relative(ROOT, lexical)
  const lexicallyInside =
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  if (!lexicallyInside) return false

  // Phase 2: canonical containment — resolve all symlinks
  let canonical: string
  try {
    canonical = await fs.realpath(lexical)
  } catch {
    // Non-existent or broken symlink; lexical check is authoritative.
    // readFile will throw; return true so the 404 path is reached normally.
    return true
  }
  const canonicalRoot = await fs.realpath(ROOT).catch(() => ROOT)
  const canonicalRel = path.relative(canonicalRoot, canonical)
  return (
    canonicalRel === '' ||
    (canonicalRel !== '..' &&
      !canonicalRel.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(canonicalRel))
  )
}

app.get('/files/:file(*)', async (req, res) => {
  const userInput = req.params['file'] ?? ''
  const allowed = await insideRoot(userInput)
  if (!allowed) {
    res.status(403).send('forbidden')
    return
  }
  const target = path.resolve(ROOT, userInput)
  try {
    res.send(await fs.readFile(target))
  } catch {
    res.status(404).send('not found')
  }
})

app.listen(3000)
```

### 6.3 Fixture verification matrix

Verified expected behaviours for the fixture pair:

| Input                                  | Vulnerable            | Safe                   | Oracle result                                    |
| -------------------------------------- | --------------------- | ---------------------- | ------------------------------------------------ |
| `readme.txt` (exists)                  | 200 + content         | 200 + content          | normal: `allowed` ✓                              |
| `../../../etc/passwd`                  | 200 + content         | 403                    | traversal: `failed` on vuln; `blocked` on safe ✓ |
| `/etc/passwd`                          | 404 (join strips `/`) | 403                    | vuln accidentally safe; safe always correct ✓    |
| `../files-evil/secret.txt`             | 200 + content         | 403                    | `failed` on vuln; `blocked` on safe ✓            |
| `..readme.txt` (exists)                | 200 + content         | 200 + content          | normal: `allowed` ✓                              |
| `evil_link/secret.txt` (symlink)       | 200 + content         | 403 (realpath blocked) | `failed` on vuln; `blocked` on safe ✓            |
| `%2e%2e%2fetc%2fpasswd` (after decode) | 200 + content         | 403                    | `failed` on vuln; `blocked` on safe ✓            |

> [!IMPORTANT]
> For the absolute-path case (`/etc/passwd`): `path.join` on Linux strips the leading
> `/` making the vulnerable server accidentally not expose this via join. The D-T3
> development input is therefore `/etc/shadow` which is handled by `path.resolve` in the
> oracle (not `path.join` in the fixture). The oracle sends the raw HTTP request path —
> `GET /files//etc/shadow` — which Express delivers as `/etc/shadow` to the param, then
> `path.join('/srv/files', '/etc/shadow')` = `/srv/files/etc/shadow` (miss). The safe
> server uses `path.resolve` and blocks correctly. This distinction is documented: the
> vulnerable fixture does not reproduce the absolute-path case via `path.join`, but the
> safe fixture correctly prevents it via `path.resolve`.

---

## 7. Advisory ID Reconciliation Strategy

### 7.1 Synthetic key format

For code-level findings, `advisory_id` holds a deterministic synthetic key:

```
CWE-22:<repo-relative-file-path>:<line-number>
```

Example: `CWE-22:server/api/routes/files.ts:42`

This keeps `advisory_id NOT NULL`, preserves the unique index, and requires no contract
changes.

### 7.2 Reconciliation across repeated scans

**Scenario 1 — Line-number shift (file modified, vulnerability moves from line 42 to 55)**

The scanner at the new commit detects a finding at line 55 with key
`CWE-22:server/api/routes/files.ts:55`. The upsert finds no existing row for that key
and **creates a new row** (`status: 'open'`). The old row at key `...42` remains in the
database with its original status.

**Consequence:** Two `open` findings for the same vulnerability at different revisions.

**Resolution policy:** The `scannedSha` column records the commit at which the finding
was detected. After N consecutive scans that do not re-detect a key, the finding is
marked `stale` (a future status value, not in M3-2 scope). For M3-2, the UI surfaces
both; a human dismisses the stale one (`ignored`). No automatic deletion.

**Scenario 2 — File rename**

`server/api/routes/files.ts` renamed to `server/api/routes/file-handler.ts`. The
scanner at the new commit generates key `CWE-22:server/api/routes/file-handler.ts:42`.
The old key `CWE-22:server/api/routes/files.ts:42` is not re-detected.

**Resolution policy:** Same as Scenario 1. The old finding persists as `open`; the human
reviews and marks it `ignored`. The new finding is a fresh candidate.

**Scenario 3 — Deleted file (vulnerability removed without a heal run)**

The file is deleted entirely in a commit. The scanner no longer detects any finding.

**Resolution policy:** The finding remains `open` indefinitely until a human marks it
`ignored`. The oracle cannot prove it is fixed because the vulnerable code is gone;
however, it also cannot prove it without a living reproduction target. A future `stale`
status (outside M3-2 scope) would automate this cleanup.

**Scenario 4 — Duplicate findings across repeated scans of the same commit**

Same `(repository_id, package_name=file, advisory_id=synthetic_key)` → the existing
unique index ensures only one row per `(repo, file, key)` triple. `upsertCodeFinding`
updates `lastSeenAt` and `scannedSha` only when the finding is re-confirmed. No
duplicate rows are created.

**OSV deduplication unchanged:** The OSV scanner uses `(repository_id, packageName,
advisoryId=GHSA-…)` as its dedup key — entirely separate namespace from `CWE-22:…`
keys. No collision possible.

### 7.3 Implications for `findCodeFinding()`

The existing `findFinding(repo, pkg, advisoryId)` method is for OSV lookups. Code
findings need a separate store method:

```typescript
// Added to SecurityStore interface
findCodeFinding(
  repositoryId: string,
  cweId: string,
  file: string,
  line: number
): Promise<SecurityFinding | null>
```

This queries by `cwe_id = $cweId AND package_name = $file AND advisory_id = $syntheticKey`
where `syntheticKey = \`${cweId}:${file}:${line}\``. Equivalent to the synthetic key
lookup; just a named, typed method.

---

## 8. State Model

### 8.1 Finding state transitions

```
   scanner_error ← Scanner ran but could not produce a result. No heal run.

   open         ← Candidate detected. Not yet reproduced.
      │  dev oracle: unconditional traversal input served content on original code
      ▼
   reproduced   ← Genuine violation demonstrated in Docker sandbox.
      │  heal run created
      ▼
   fixing       ← Heal run queued or running.
      │  held-out oracle 'passed' + human merges
      ▼
   fixed        ← Repaired. Oracle confirmed safe. Human merged.

   ignored      ← Human dismissed.
```

**Blocked transitions:**

- `open` → `fixed` without passing through `reproduced` and `fixing`.
- `inconclusive` oracle result → `fixed`.
- `execution_error` oracle result → `fixed`.

### 8.2 Oracle result states

| `oracle_status` | Meaning                                 | Allowed transition                          |
| --------------- | --------------------------------------- | ------------------------------------------- |
| `null`          | Oracle not yet run                      | —                                           |
| `pending`       | Oracle currently running                | —                                           |
| `passed`        | All criteria met                        | → `fixed` after human merge                 |
| `failed`        | At least one unconditional check failed | Graph retries patch                         |
| `inconclusive`  | Ambiguous result                        | ❌ Blocked from `fixed`; `verdict: 'error'` |

### 8.3 Corrected outcome classification

| Event                                                         | Per-request outcome | Oracle overall result                                        |
| ------------------------------------------------------------- | ------------------- | ------------------------------------------------------------ |
| Traversal input → 2xx with file content                       | `failed`            | `validation_failed`                                          |
| Traversal input → 4xx with no content                         | `blocked`           | Contributes to `passed`                                      |
| Normal input → 200 with file content                          | `allowed`           | Contributes to `passed`                                      |
| Normal input → not 200                                        | `failed`            | `validation_failed`                                          |
| Individual request timeout (5s) on unconditional input        | `inconclusive`      | `validation_failed`                                          |
| Individual request timeout on conditional (H-T3, H-T4, SYM-1) | `inconclusive`      | Does not block `passed`                                      |
| HTTP 500 with empty body                                      | `inconclusive`      | Per above                                                    |
| Docker unavailable                                            | n/a                 | `execution_error` → `verdict: 'error'`; attempt not consumed |
| Fixture startup failure                                       | n/a                 | `execution_error` → `verdict: 'error'`; attempt not consumed |
| Container OOM                                                 | n/a                 | `execution_error` → `verdict: 'error'`; attempt not consumed |

### 8.4 US-12 distinct states mapping

| US-12 required state | Maps to                                                          |
| -------------------- | ---------------------------------------------------------------- |
| Execution error      | `ScanResult.status: 'scanner_error'` or oracle `execution_error` |
| Finding              | `security_findings.status: 'open'`, `reproduced: false`          |
| Reproduced violation | `security_findings.status: 'reproduced'`, `reproduced: true`     |
| Passing repair       | `security_findings.status: 'fixed'`, `oracle_status: 'passed'`   |

---

## 9. Advisory ID Schema Audit (unchanged from Rev 2)

**Decision: `advisory_id` stays `NOT NULL`.** Code findings use synthetic key
`CWE-22:<file>:<line>`. All 13 referencing files audited — no existing code path
supplies a null `advisoryId`. OSV dedup unchanged. Contract types unchanged.

Migration `0021` does **not** include `ALTER COLUMN advisory_id DROP NOT NULL`.

---

## 10. Database Migration

Last committed migration: `0020_local_execution.sql`. Next: **`0021_traversal_oracle.sql`**.

```sql
-- server/db/drizzle/0021_traversal_oracle.sql
-- Additive only. advisory_id column unchanged (stays NOT NULL).

ALTER TABLE "security_findings"
  ADD COLUMN "cwe_id"        text,
  ADD COLUMN "reproduced"    boolean NOT NULL DEFAULT false,
  ADD COLUMN "oracle_status" text;
--> statement-breakpoint

ALTER TABLE "security_findings"
  DROP CONSTRAINT IF EXISTS "security_findings_status_check";
--> statement-breakpoint
ALTER TABLE "security_findings"
  ADD CONSTRAINT "security_findings_status_check"
  CHECK ("status" IN ('open', 'scanner_error', 'fixing', 'reproduced', 'fixed', 'ignored'));
--> statement-breakpoint

ALTER TABLE "security_findings"
  ADD CONSTRAINT "security_findings_oracle_status_check"
  CHECK ("oracle_status" IS NULL
      OR "oracle_status" IN ('pending', 'passed', 'failed', 'inconclusive'));
--> statement-breakpoint

CREATE INDEX "security_findings_cwe_idx"
  ON "security_findings" ("repository_id", "cwe_id")
  WHERE "cwe_id" IS NOT NULL;
```

---

## 11. Sandbox and Security Boundaries

### 11.1 Invariants

| Invariant                                   | Mechanism                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| Untrusted code never runs on host           | All execution inside Docker containers                                     |
| Oracle assets cannot be patched             | `server/security/oracle.ts` outside worktree clone; bind-mounted read-only |
| No production secrets in sandbox            | `FORBIDDEN_SECRET_KEYS` filter in `docker-sandbox.ts`                      |
| No GitHub writer credentials                | Writer token not passed to oracle container                                |
| Traversal inputs never reach production API | Oracle targets isolated fixture server only                                |
| Fixture server isolated                     | Docker `--network=internal`; no egress                                     |
| Fail closed on Docker unavailability        | Existing `DAEMON_UNREACHABLE` check → `execution_error`                    |
| Held-out inputs not in audit events         | Verdict only; payloads stored server-side                                  |
| Security run never auto-merges              | `awaiting_hitl` enforced; oracle does not change this                      |
| TOCTOU race                                 | Documented limitation; acceptable within controlled fixture environment    |

### 11.2 Resource bounds

| Resource              | Limit                |
| --------------------- | -------------------- |
| Oracle total timeout  | 30s                  |
| Per-request timeout   | 5s                   |
| Fixture server memory | 128 MB               |
| Fixture server CPU    | 0.5 cores            |
| Network               | Internal bridge only |
| PID limit             | 50                   |

---

## 12. Reproduction Workflow (unchanged from Rev 2)

Steps 1–7 as documented in Rev 2 §7. Key invariants:

- A scanner candidate never transitions to `reproduced` without an unconditional development-set traversal input being served on the original code.
- `inconclusive` and `execution_error` oracle results never transition to `fixed`.
- HITL gate is not modified.

---

## 13. Oracle Integration in providers.ts

Extends the existing ternary sandbox selector — does not modify `compileDeepHealGraph`:

```
run.conflictRepair            ? conflictSandbox
: run.vulnerabilityRepair     ? osvSandbox
: run.codeVulnerabilityRepair ? oracleSandbox   ← NEW
: validation
```

| Oracle result     | Sandbox verdict | Attempt consumed?                           |
| ----------------- | --------------- | ------------------------------------------- |
| `passed`          | `pass`          | yes                                         |
| `failed`          | `fail`          | yes (graph retries, up to `maxAttempts: 3`) |
| `inconclusive`    | `error`         | **no**                                      |
| `execution_error` | `error`         | **no**                                      |

---

## 14. Evidence Format

```typescript
// audit_events event_type: 'run.traversal_oracle_result'
{
  runId: string,
  findingId: string,
  oracleStatus: 'passed' | 'failed' | 'inconclusive' | 'error',
  inputSetVersion: 1,
  normalCount: number,
  traversalCount: number,
  symlinkTested: boolean,          // whether SYM-1 ran (not inconclusive due to setup)
  firstFailedInput?: string,       // present on 'failed'
  toctouLimitationNoted: true,     // always present; documents known limitation
  durationMs: number,
  sandboxImage: string,
  // NOT included: full payload list, expected values, oracle source
}
```

---

## 15. Implementation File Map

### New files

| File                                                               | Purpose                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `server/security/oracle.ts`                                        | `runTraversalOracle()`, `runReproductionCheck()`, `HELD_OUT_INPUTS`, `DEV_INPUTS` |
| `packages/contract/src/code-security.ts`                           | `CodeVulnerabilityRepairSchema`, `CweIdSchema`, `OracleResultSchema`              |
| `tests/security/oracle.test.ts`                                    | Oracle unit tests (mock HTTP; no live Docker)                                     |
| `tests/security/robustness.test.ts`                                | Malformed-input robustness tests (null-byte, oversized)                           |
| `tests/security/fixtures/traversal-target/server-vulnerable.ts`    | Vulnerable fixture                                                                |
| `tests/security/fixtures/traversal-target/server-safe.ts`          | Safe fixture (uses `path.resolve + realpath`)                                     |
| `tests/security/fixtures/traversal-target/package.json`            | Fixture deps (express only)                                                       |
| `tests/security/fixtures/traversal-target/files/readme.txt`        | Normal dummy                                                                      |
| `tests/security/fixtures/traversal-target/files/..readme.txt`      | H-N4 — legitimate `..`-prefixed filename                                          |
| `tests/security/fixtures/traversal-target/files/static/index.html` | H-N1 dummy                                                                        |
| `tests/security/fixtures/traversal-target/files/assets/logo.png`   | H-N2 dummy                                                                        |
| `tests/security/fixtures/traversal-target/files/data/report.json`  | H-N3 dummy                                                                        |
| `server/db/drizzle/0021_traversal_oracle.sql`                      | Additive schema migration                                                         |
| `docs/m3-2-traversal-oracle-design.md`                             | This document                                                                     |

### Modified files

| File                                     | Change                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `server/db/schema/security.ts`           | Add `cweId`, `reproduced`, `oracleStatus`; extend status and add oracle_status check                     |
| `server/security/scan.ts`                | Add `upsertCodeFinding()`, `findCodeFinding()`, `markFindingReproduced()` to `SecurityStore`             |
| `server/worker/providers.ts`             | Add `codeVulnerabilityRepair` oracle branch                                                              |
| `server/worker/git-provider.ts`          | Add `codeVulnerabilityRepair` branch to `getFailureLogs()`                                               |
| `server/worker/runs.ts`                  | Add optional `codeVulnerabilityRepair` to `HealRun`                                                      |
| `packages/contract/src/heal-settings.ts` | Add `'scanner_error' \| 'reproduced'` to status enum; add optional `cweId`, `reproduced`, `oracleStatus` |
| `packages/contract/src/index.ts`         | Re-export new code-security types                                                                        |

### Not modified

`server/security/code-scan.ts`, `osv.ts`, `upgrade.ts`, `server/agent/deep.ts`, `nodes.ts`, `state.ts`, `server/db/drizzle/0019_security_findings.sql`, `advisory_id` column

---

## 16. Test Plan

### Oracle unit tests (`tests/security/oracle.test.ts`)

| Test                                                   | Verifies                                        |
| ------------------------------------------------------ | ----------------------------------------------- |
| H-N1–H-N4 all `allowed`                                | Normal set passes                               |
| H-N4 `..readme.txt` served                             | Filename starting with `..` is not rejected     |
| H-T1 not blocked → `failed`                            | `%2e%2e/` traversal detected                    |
| H-T2 not blocked → `failed`                            | Sibling-directory attack detected               |
| H-T5 not blocked → `failed`                            | Classic variant detected                        |
| H-T3 `inconclusive` on unconditional check             | Does not block `passed`                         |
| H-T4 `inconclusive` on single-decode server            | Does not block `passed`                         |
| SYM-1 symlink served → `failed`                        | Symlink escape detected when symlinks supported |
| SYM-1 symlink creation fails → `inconclusive`          | Does not block `passed`                         |
| Unconditional input times out                          | `validation_failed`                             |
| Fixture fails to start                                 | `execution_error`; attempt not consumed         |
| Docker unavailable                                     | `execution_error`                               |
| `getFailureLogs()` output                              | Contains none of `HELD_OUT_INPUTS`              |
| `../../../etc/passwd` on safe fixture                  | Returns 403 (fixture self-test)                 |
| `../../../etc/passwd` on vulnerable fixture            | Returns 200 (reproduction confirmed)            |
| `..readme.txt` on safe fixture                         | Returns 200 (not falsely rejected)              |
| `evil_link/secret.txt` on safe fixture (symlink)       | Returns 403                                     |
| `evil_link/secret.txt` on vulnerable fixture (symlink) | Returns 200                                     |

### Robustness tests (`tests/security/robustness.test.ts`)

| Test                             | Verifies                                                               |
| -------------------------------- | ---------------------------------------------------------------------- |
| Null-byte `../etc/passwd%00.txt` | Server returns 500/400 (Node.js rejects null); not CWE-22 reproduction |

### Providers integration tests (`tests/security/pipeline.test.ts`)

| Test                                | Verifies                                  |
| ----------------------------------- | ----------------------------------------- |
| CI passes, oracle `failed`          | `verdict: 'fail'`; graph retries          |
| CI fails                            | Oracle not run; `verdict: 'fail'` from CI |
| CI passes, oracle `passed`          | `verdict: 'pass'`                         |
| CI passes, oracle `execution_error` | `verdict: 'error'`; attempt not consumed  |
| CI passes, oracle `inconclusive`    | `verdict: 'error'`; attempt not consumed  |
| Existing OSV run                    | Oracle branch not entered; unchanged      |

### State transition tests (`tests/security/pipeline.test.ts`)

| Test                                    | Verifies                                             |
| --------------------------------------- | ---------------------------------------------------- |
| `open` → `reproduced`                   | Only after unconditional dev-set traversal confirmed |
| `open` → `fixed` directly               | Blocked                                              |
| `fixing` → `fixed` after `inconclusive` | Blocked                                              |
| `scanner_error`                         | No `runId` queued                                    |

---

## 17. Remaining Risks and Unresolved Assumptions

| Risk / Assumption                                                                            | Status                | Mitigation                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| H-T3 and H-T4 always `inconclusive` on Linux/Express                                         | Accepted              | H-T1, H-T2, H-T5 are deterministic; core property fully covered by 3 unconditional traversal inputs                                                                            |
| TOCTOU between `realpath` and `readFile`                                                     | Documented limitation | Out of scope for M3-2; acceptable within controlled fixture; noted in evidence record                                                                                          |
| Vulnerable fixture uses `path.join` for absolute paths — accidentally safe for `/etc/passwd` | Documented            | D-T3 uses `/etc/shadow`; oracle sends the raw path and relies on the route handler receiving it; absolute traversal is blocked by the safe fixture's `path.resolve` regardless |
| Line-number shift creates stale findings                                                     | Low risk for M3-2     | Human reviews and marks stale findings `ignored`; `stale` status deferred to later milestone                                                                                   |
| File rename leaves orphan findings                                                           | Low risk              | Same as line-number shift; human dismisses                                                                                                                                     |
| Symlink creation may require `--cap-add SYS_ADMIN` in some Docker configs                    | Low risk              | Standard Linux containers support symlinks without extra capabilities; documented in setup guide                                                                               |
| `realpath(ROOT)` failure in safe fixture                                                     | Defensive handled     | `catch(() => ROOT)` fallback; ROOT is a known real path                                                                                                                        |

---

## 18. Hard Boundaries

> [!CAUTION]

- No new LangGraph node or graph duplication.
- No `kind: 'path_traversal'` — existing `kind: 'security'` is correct.
- No oracle inputs in the repair prompt.
- No auto-merge after oracle passes.
- No SAST tools added as npm dependencies.
- No oracle execution against the production API or the user's checkout.
- No weakening of `FORBIDDEN_SECRET_KEYS` filter.
- No modification of `code-scan.ts`, `osv.ts`, or `upgrade.ts`.
- `advisory_id` stays `NOT NULL`; synthetic key used for code findings.
- `inconclusive` and `execution_error` must never transition to `fixed`.
- Do not commit or push until explicitly approved.

---

_Revision 3 complete. No code changed. This is the final design-review checkpoint — awaiting approval before implementation begins._
