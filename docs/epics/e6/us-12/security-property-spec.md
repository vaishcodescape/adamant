# Adamant US-12 — Supported Security Property Specification

**Milestone:** EPIC E6 / US-12 (_Demonstrate the Supported Security Property_)  
**Date:** 2026-11-29  
**Supported CWE:** **CWE-22 — Improper Limitation of a Pathname to a Restricted Directory ('Path Traversal')**

---

## 1. Formal Property Definition

Given a configured canonical root directory $R$ and an untrusted user path input $U$:

1. **Null-byte rejection:** $U$ must not contain `\0`.
2. **Phase 1 — Lexical Containment (`path.resolve` + `path.relative`):**
   - Let $L = \text{path.resolve}(R, U)$ and $\Delta_L = \text{path.relative}(R, L)$.
   - $L$ is lexically inside $R$ iff $\neg\text{isAbsolute}(\Delta_L) \land \Delta_L \neq \text{".."} \land \neg\Delta_L.\text{startsWith}(\text{".."} + \text{sep})$.
   - Specifically rejects sibling-prefix bypasses (`/srv/files-evil/secret.txt` against `/srv/files`) while preserving legitimate dot-prefixed filenames (`..readme.txt`).
3. **Phase 2 — Canonical Containment (`fs.realpathSync`):**
   - When the filesystem target resolves via `realpathSync`, let $R_c = \text{realpathSync}(R)$ and $T_c = \text{realpathSync}(L)$.
   - Require the exact same relative displacement invariant between $R_c$ and $T_c$, defeating symlink escapes inside $R$ pointing outside $R$.
4. **Control-Plane Invariants (`M3-3` & `M3-4`):**
   - **Static Scanner Separation:** Weak `.startsWith()` guards without `path.relative` are NOT suppressed in `scanSourceCode()`.
   - **Bounded Security Patch Policy:** Security repair patches may touch at most 3 production files / 150 changed lines, and are refused before disk mutation if touching tests, fixtures, CI, package manifests, or security/oracle modules.
   - **Oracle Fail-Closed + Mandatory HITL Gate:** A security fix never auto-merges (`awaiting_hitl` only, `mergePr` requires explicit maintainer authorization).

---

## 2. Demonstration Scope & Threat Boundaries

- **Demonstrated Live:** Static CWE-22 detection (`scanSourceCode`), live HTTP/filesystem reproduction & oracle verification (`runReproductionCheck`, `runTraversalOracle`) over vulnerable vs weak-prefix (`.startsWith`) vs repaired canonical containment servers, and `validateBoundedPatch` + `compileHealGraph` (`kind: 'security'`, HITL enforced).
- **Platform Boundary:** Symlink probe (`SYM-1`) attempts creating an actual filesystem symlink inside the isolated temp root and explicitly reports `inconclusive` vs `blocked` if the Windows host denies unprivileged symlink creation (`EPERM`).
