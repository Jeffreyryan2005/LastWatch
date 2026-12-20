# Night Shift Demo Video & Submission Playbook (≤ 3:00)

Target: **2 min 45 sec** hard stop (never exceed 3:00). Record at 1080p, crisp terminal font (16–18px), real voiceover (no AI TTS voice!).

## Scene-by-Scene Breakdown

| Time | Visual | Voiceover Beat |
|---|---|---|
| `0:00–0:20` | Terminal + brief problem slide (`lastwatch` architecture) | "Every dev team wakes up to flaky tests and rotting SonarQube issues. We built LastWatch — a 5-agent Omega crew that delegates every code fix to Tirion and only opens a draft PR when repeated tests and SonarQube pass." |
| `0:20–0:55` | **Real screen capture of Tirion** editing/verifying a module in LastWatch + Vortex/SonarQube check | Show Tirion actively building code and fixing a SonarQube issue — proves Tirion is central to the build (25 pts). |
| `0:55–1:30` | `runs/<shiftId>/events.jsonl` scrolling + timestamp span showing **6–8+ continuous hours** + SonarQube Cloud dashboard showing passing gate on `main` | Point out the untouched default SonarQube quality gate and the continuous overnight timestamps with zero human input. |
| `1:30–2:15` | **LIVE Pull-the-Plug Test** (split screen: worker running on left, `taskkill /F` / `Ctrl+C` mid-item, then `npm run resume`) | Kill it right in the middle of item #2. Restart with `npm run resume`. Highlight `skipping N completed step(s)` and prove item #1 never re-ran. |
| `2:15–2:45` | Open `runs/latest-report/morning-report.html` in browser — zoom into **What Went Wrong / Refused to Touch** + SonarQube delta + PR link | "Most agent demos hide failures. Ours puts the patch it reverted at 3 AM right at the top. Code, 8-hour log, and crash-recovery test are all linked below." |

## Social Post Checklist (Keychron Keyboard Bonus)

Post on **both X and LinkedIn before Wed, Dec 23, 2026, 11:59 PM IST** and add both URLs to Part 4 of `/submit`.

- **X tags:** `@SonarSource` `@FutureAGI_` `@WeMakeDevs`
- **LinkedIn tags:** `Sonar`, `Future AGI`, `WeMakeDevs`
- **Say explicitly:** it's for the **Night Shift hackathon**
- **Best angle:** post a short 30-sec clip of the **pull-the-plug kill & resume** + a crisp screenshot of the **honest Morning Report** (especially a self-reverted patch!). Real engineering screenshots crush generic launch threads.

## Final Submission Checklist (`/hackathons/nightshift/submit`)

- [ ] Both team members (you + Imaya) registered & teamed up on WeMakeDevs
- [ ] `github.com/future-agi/omega` starred (Apple HomeView draw)
- [ ] Public GitHub repo with MIT `LICENSE`, clean `README.md`, `.env.example`, zero committed secrets
- [ ] Untouched **SonarQube Cloud** quality gate passing on `main` (copy URL)
- [ ] Real **6+ hour continuous untouched** run log committed in `runs/<shiftId>/events.jsonl` (copy URL)
- [ ] **Demo video ≤ 3:00** on YouTube or Loom (public/unlisted)
- [ ] Select **"Best: Omega agents hand every code change to Tirion, and nothing merges until SonarQube passes it"**
- [ ] Paste **Morning Report URL** into Part 2 (AirPods 5 bonus — both team members!)
- [ ] Fill out **Part 3 Feedback** honestly on Tirion and Omega (what worked, what broke, what's missing)
- [ ] Add X + LinkedIn post URLs into **Part 4**
