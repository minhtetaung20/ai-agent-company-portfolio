# AI Agents Company

**An autonomous content studio run by AI agents, with a human owner who approves every release.**

> **Battle Atlas Company** (the name the platforms see) uses YouTube API Services: [about the tool](legal/README.md) · [Privacy Policy](legal/privacy.md) · [Terms of Service](legal/terms.md)

The software plans, writes, illustrates, voices, edits and packages short history videos for a multi-platform
channel (TikTok, YouTube, Facebook), in English and Burmese, on a single Windows laptop. A Chief agent takes the
owner's requests and delegates to floor managers, who hand work to their staff. Nothing is published, paid for or
deleted without the owner's approval, and every paid step stays inside a monthly budget.

> Portfolio copy of a private project. Channel data, scripts, licensed media and map data are not included.

---

## What it does

| Stage | What happens |
|---|---|
| **Plan** | A topic queue and a daily planner create script requests inside daily and monthly money limits. |
| **Write** | Four Claude agents in sequence: fact-checker (with sources), scriptwriter, shot planner, Burmese translator. Each reads the *lessons* that concern it. |
| **Storyboard** | The shot plan becomes a timed storyboard; quality checks (hook within 3 s, no gaps, length > 60 s for TikTok) block bad plans. |
| **Maps** | A WebGL renderer (Three.js) draws relief maps, a zooming globe, region washes, animated arrows, fortresses and labels in a paper-and-ink style, for free. |
| **Voice** | Narration is spoken per short chunk, checked for duration/character ratio and duplicates, and drives the timing of every shot and subtitle. |
| **Edit** | The draft cut composes maps, cards, word-highlighted subtitles (or Burmese subtitles shaped by HarfBuzz), voice, music bed and SFX, normalises to −14 LUFS and encodes H.264 + AAC with WebCodecs into a hand-written MP4 muxer. |
| **Review** | Each video reaches the owner by 18:00 the day before posting. Approve, or reject with a reason: the reason becomes a lesson and, if the script is at fault, a revision request. |
| **Package** | Approved videos become posting packages: file, caption, title/description with sources, AI-label decision, and step-by-step posting notes in Burmese. |
| **Learn** | 24 h after posting, the numbers are analysed shot by shot (retention drops tied to what was on screen), and weak points feed the next videos. |
| **Engage** | A comment inbox sorts comments and drafts polite replies in the commenter's language; spam, insults and sensitive topics go to the owner. |
| **Long-video first** | One weekly 16:9 documentary (chapters, sources, narrative-arc checks) is planned, voiced and drawn; a clip-editor agent cuts 5–7 vertical 65–90 s clips from it that reuse its audio, and a release plan schedules YouTube, Shorts, TikTok and the Burmese Facebook version in order. A similarity checker flags titles or openings too close to earlier videos. |
| **Money & plans** | Subscription history (start, change, stop) turned into exact per-charge costs, set against platform income month by month; the phone asks a day before each renewal whether the plan changed. |
| **Money from the phone** | Typed money lines (Burmese or English) or a receipt screenshot sent to the bot become a confirm card; screenshots are read by Claude vision only under an owner-set daily cap, and nothing is saved until the owner presses ✅. |
| **Rehearsal** | One command runs the whole night path (plan → script → long and clip storyboards → maps → voice → drafts through a real server → release slots → phone approval → packages) in a throwaway copy with stand-in providers; it is also a test. |
| **Chief on the phone** | Free text to the bot reaches the Chief agent (same conversation as the laptop page); actions that change records come back as ✅/❌ cards and run only when pressed. |
| **Credit guard** | Paid media jobs check per-video, monthly and keep-at-least limits against the provider's live balance before spending; refusals reach the phone; estimates vs real use are tracked for drift. |
| **Auto-upload** | Approved videos go to YouTube (private + publishAt, AI disclosure, captions, thumbnail) and a Facebook Page (scheduled, never Story) through the platforms' OAuth; Undo deletes the scheduled upload. |
| **QC agent** | Claude reviews script, Burmese lines, caption and thumbnail before the phone card and adds one QC line; it never decides. |
| **YouTube Insights** | Weekly Analytics pull with the biggest retention drop, sent to the phone and given to the Chief. |
| **Brand pack** | Opening sting, corner mark, chapter lower-thirds, end card and thumbnail emblem drawn on every draft. |
| **Policy watch** | Daily RSS read of official platform blogs and narrow news searches; new rule and monetization headlines go to the owner's phone. |
| **Phone review** | Each video reaches the owner's phone as a small preview (encoded in the same WebCodecs pass) with Approve/Reject buttons; only the owner's own chat is obeyed, and an approval sends the caption and posting steps back. |
| **Notify** | One-way phone notices (Telegram) when a video waits for review, a review is late, numbers are due, errors appear or the budget runs low; deduplicated, rate-limited, held during quiet hours, token kept in Windows Credential Manager. |

## Architecture

```mermaid
flowchart LR
  Owner((Owner)) -- requests / approvals --> Chief
  Chief --> Scripts[Script Desk] & Studio[Video Studio] & Posting[Posting Desk] & Analytics & Finance
  Scripts -->|Claude agents + lessons| Storyboard
  Storyboard --> MapPlanner[Map planner] --> Renderer[WebGL map renderer]
  Storyboard --> Voice[Voice chunks + QA]
  Renderer & Voice --> Draft[Draft cut: WebCodecs H.264/AAC + MP4 muxer]
  Draft --> Gate{Rulebook quality gate}
  Gate --> Review[Owner review<br/>day before posting]
  Review -- approve --> Package[Posting package]
  Review -- reject + reason --> Lessons[(Lessons)]
  Package --> Analytics --> Lessons
  Lessons --> Scripts
  Budget[(Monthly budget)] -.gates every paid call.-> Scripts & MapPlanner & Chief
```

The office itself is a 3D New York tower (Three.js) whose floors are the departments; agents sit, walk and take
coffee breaks, the city follows Japan's time, season and live weather, and each floor opens its desk page.

## Engineering choices

- **Node 24 + TypeScript without a build step** (`--experimental-strip-types`), strict compiler options, one dependency (`three`).
- **Append-only JSONL logs** as the system of record (events, scripts, money, reviews, lessons, analytics, inbox), with daily backups and a health page.
- **Local-first and safe by default**: the server listens on loopback only, every form uses a one-time CSRF token and an origin check, pages ship a strict Content-Security-Policy, and API keys live only in Windows Credential Manager.
- **Money is a gate, not a report**: each Claude call reserves its worst-case cost first and is refused if it could pass the per-call ceiling, the daily cap or the monthly budget.
- **Frame-exact video in the browser**: frames are drawn at exact timestamps and encoded with WebCodecs, so a slow laptop takes longer but never drops frames; audio is mixed and loudness-normalised in JavaScript.
- **Playbook as code**: platform rules (length, captions, AI labels, safe areas, loudness) live in a versioned rules file and block releases that break them.
- **Decision log**: every behaviour change is recorded with its reason and consequence (`docs/DECISIONS.md`, 60+ entries).
- **Tests**: 527 automated tests (`node --test`) covering money limits, security checks, pipelines and pages.

## Repository layout

```
company/src      server, agents, pipelines, pages (TypeScript)
company/public   browser code: 3D office, map renderer, draft cut / encoder
company/rules    platform rulebook, name dictionary, asset and license registry
company/test     automated tests
scripts          Windows starters (PowerShell), map asset builder (Python)
docs             decision log
```

## Running

Requires Windows, Node 24 and Microsoft Edge (WebGL + WebCodecs). `npm test` and `npm run typecheck` in
`company/`. The full pipeline needs private assets (map data, licensed media) and API keys that are not part of
this copy; some tests that read those assets are expected to fail here.

## Status

Build and test phase: the whole path from topic to approved posting package runs on the laptop. Paid voice and
image providers, and platform APIs for posting and analytics, are connected only after the owner's approval.

---

© 2026. All rights reserved. Shown as a portfolio; no license is granted to reuse the code.
