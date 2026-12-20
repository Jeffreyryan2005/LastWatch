# LastWatch Morning Handover — `shift-2026-12-20t1101z`

> 8h 1m shift complete: 0 clean fix(es) ready, 11 self-reverted, 0 left for a human.

- **Window:** 20 Dec, 16:31 → 21 Dec, 00:32 (Asia/Kolkata)
- **Duration:** 8h 1m across 16 cycle(s)
- **Target:** `C:\Users\user\Desktop\Night shift` (`main`)
- **Tirion invocations:** 11 (11,48,933 tokens)
- **Crash recoveries:** 0

## SonarQube Quality Gate Delta

| Metric | Baseline | Latest |
|---|---:|---:|
| Gate status | `OK` | `OK` |
| Open issues | 11 | 11 |
| Bugs | 0 | 0 |
| Vulnerabilities | 8 | 8 |
| Code smells | 3 | 3 |

## Verified Fixes

None landed overnight.

## What Went Wrong / Refused to Touch

- **`REVERTED` — VULNERABILITY: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation.** (`sonar-AaKSxkTNJ7EgO8WEUFym`)
  - Why: Empty patch: no files were modified.
  - Policy blocks: Empty patch: no files were modified.
- **`REVERTED` — VULNERABILITY: Use full commit SHA hash for this dependency.** (`sonar-AaKSxkTNJ7EgO8WEUFyn`)
  - Why: Empty patch: no files were modified.
  - Policy blocks: Empty patch: no files were modified.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUvJ7EgO8WEUFys`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUvJ7EgO8WEUFyt`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUvJ7EgO8WEUFyu`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUvJ7EgO8WEUFyv`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUvJ7EgO8WEUFyw`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — CODE_SMELL: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.** (`sonar-AaKSxkUrJ7EgO8WEUFyr`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — VULNERABILITY: Make sure the "PATH" variable only contains fixed, unwriteable directories.** (`sonar-AaKSxkUoJ7EgO8WEUFyq`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — CODE_SMELL: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.** (`sonar-AaKSxkUmJ7EgO8WEUFyo`)
  - Why: SonarQube quality gate returned ERROR.
- **`REVERTED` — CODE_SMELL: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.** (`sonar-AaKSxkUmJ7EgO8WEUFyp`)
  - Why: SonarQube quality gate returned ERROR.

_Source log: `runs/shift-2026-12-20t1101z/events.jsonl` (128 events recorded)._
