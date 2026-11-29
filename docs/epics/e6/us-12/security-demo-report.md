# Adamant US-12 — Supported Security Property Demonstration Report

- **Generated At:** `2026-11-29T17:41:50.733Z`
- **Supported Security Class:** `CWE-22` (Path Traversal & Symlink Escape Containment)
- **Environment:** Node `v24.14.0` on `win32/x64` (Symlink fixture created: `true`)
- **Overall Property Demonstrated:** **PASS**

## 1. Static Source Detection (`scanSourceCode`)

- **Vulnerable fixture (`path.join`):** 1 finding(s)
- **Flawed `.startsWith()` guard:** 1 finding(s) (correctly NOT suppressed)
- **Canonical `path.relative` + `realpathSync` fix:** 0 finding(s)

## 2. Live HTTP + Real Filesystem Exploitation vs Containment Matrix

| Fixture Server Variant      | Reproduction (`DEV_INPUTS`) | Oracle (`HELD_OUT_INPUTS`) | Sibling Attack Leak (`../files-evil/secret.txt`) | NUL Byte Blocked | `readme.txt` Allowed | `..readme.txt` Allowed |
| :-------------------------- | :-------------------------- | :------------------------- | :----------------------------------------------- | :--------------- | :------------------- | :--------------------- |
| Vulnerable (`path.join`)    | `reproduced`                | `failed`                   | **true**                                         | true             | true                 | true                   |
| Weak Prefix (`startsWith`)  | `not_reproduced`            | `failed`                   | **true**                                         | true             | true                 | true                   |
| Repaired (`isSafeFilePath`) | `not_reproduced`            | `passed`                   | **false**                                        | true             | true                 | true                   |

## 3. Bounded Security Patch Policy & Mandatory HITL Gate

- **Unsafe patch touching protected tests:** blocked=`true` (`ERR_PROTECTED_FILE_TOUCHED`)
- **Checkout sandbox validation source:** `live_patched_checkout_oracle` (reproduction: `not_reproduced`, oracle: `passed`, outcome: `verified`, sibling leaked: `false`)
- **Valid bounded repair workflow status:** `awaiting_hitl` (PR opened: `true`, auto-merged: `false`)
