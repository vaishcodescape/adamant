# Combined line coverage

Sources:
- GUI (Vitest): `reports/coverage/gui/lcov.info`
- Renderer logic (node --test): `reports/coverage/renderer-node/lcov.info`
- Backend + desktop main (node --test): `reports/coverage/node/lcov.info`

| Area | Lines covered | Coverage |
| --- | --- | --- |
| Server (API, worker, agent, security, sandbox) | 41801 / 48726 | 85.8% |
| Shared contracts | 4311 / 4317 | 99.9% |
| Desktop main + preload | 6108 / 10636 | 57.4% |
| Desktop renderer (UI) | 6357 / 18125 | 35.1% |
| **All code** | **58577 / 81804** | **71.6%** |
