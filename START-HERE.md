# Building the inventory system in Claude Code

Follow this top to bottom. Everything in this folder drops into your repo.

---

## 1. Install Claude Code

Claude Code needs a paid plan — Pro, Max, Team, Enterprise, or a Console account with API credits. The free Claude.ai plan doesn't include it. Also confirm your country is on Anthropic's supported list: https://www.anthropic.com/supported-countries

**macOS / Linux / WSL**

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

**Windows PowerShell**

```powershell
irm https://claude.ai/install.ps1 | iex
```

On Windows, either native Windows or WSL 2 works. Since you're installing MySQL directly rather than in a container, **native Windows is now the simpler path** — MySQL's Windows installer sets it up as a service and it just runs. Installing Git for Windows is optional but gives Claude Code a proper Bash tool. If you prefer WSL 2, install Claude Code inside the WSL terminal, not from PowerShell.

Verify:

```bash
claude --version     # should print something like 2.1.211 (Claude Code)
```

If you get `command not found`, `~/.local/bin` isn't on your PATH:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc   # or ~/.bashrc
source ~/.zshrc
```

Native installs auto-update in the background. Nothing else to do.

---

## 2. Install the other prerequisites

```bash
node --version    # need 22 LTS or newer
mysql --version   # need 8.0 or newer, 8.4 LTS preferred
git --version
npm install -g pnpm
```

Node from https://nodejs.org. For MySQL, follow **SETUP-NO-DOCKER.md** in this kit — it covers the installer for each OS, the two databases you need, and the one server setting that matters.

---

## 3. Set up the project

```bash
mkdir inventory && cd inventory
git init
```

Now copy the files from this starter kit into that folder:

```
inventory/
├─ CLAUDE.md              ← the rules Claude Code reads every session
├─ PHASES.md              ← your copy-paste prompt for each phase
├─ SETUP-NO-DOCKER.md     ← MySQL install per OS, test database, Redis alternative
├─ db/bootstrap.sql       ← creates both databases and the app user
├─ db/reset.sql           ← wipe dev data and start clean
├─ .env.example
├─ .gitignore
└─ .claude/settings.json  ← pre-approved commands so you're not clicking allow all day
```

Create the databases:

```bash
cp .env.example .env
mysql -u root -p < db/bootstrap.sql
```

The last line of that script prints your isolation level and charset. You want
`READ-COMMITTED` and `utf8mb4` — if you see anything else, fix it before continuing
(SETUP-NO-DOCKER.md, section 3). Getting this wrong surfaces much later as
mysterious lock timeouts under concurrent orders.

Commit before Claude touches anything:

```bash
git add -A && git commit -m "chore: project scaffold and rules"
```

---

## 4. Start Claude Code

```bash
cd inventory
claude
```

First run opens your browser to log in. After that you're in an interactive session.

Type `/init` first — it scans the folder and gets oriented. Since `CLAUDE.md` already exists, it'll read your rules rather than inventing its own.

Useful commands inside the session:

| Command | What it does |
|---|---|
| `/clear` | Wipe context. **Use this between phases** — stale context is the main cause of degraded output |
| `/context` | Show how full the context window is |
| `#` before a line | Save that line into CLAUDE.md permanently |
| `Esc` | Interrupt Claude mid-work |
| `Esc Esc` | Rewind to an earlier point in the conversation |
| `/rewind` | Restore files to an earlier checkpoint |
| Shift+Tab | Cycle permission modes (including plan mode) |
| `/agents` | Create specialised subagents |
| `claude -c` | Resume your last session from the shell |

---

## 5. The build loop

For every phase, run this exact cycle. It is the difference between a codebase you trust and one you rewrite in a month.

**Step 1 — Plan before code.** Press Shift+Tab until you're in plan mode, then paste the phase prompt from `PHASES.md`. Claude proposes an approach without writing files. Read it. If the schema looks wrong, argue now — it's free. Fixing a bad migration after ten files depend on it is not.

**Step 2 — Schema and migration only.** Approve just the database work first. Run `pnpm db:migrate`, open Adminer, look at the tables with your own eyes.

**Step 3 — Service plus tests.** Ask for the service layer and its Vitest tests together, then say `run the tests and fix until green`. Claude will iterate on its own.

**Step 4 — Router last.** Thin. If the router has logic in it, push back.

**Step 5 — Review pass.** Start a fresh `/clear` and paste:

> Review the module I just built against CLAUDE.md. Specifically: where can stock change outside applyMovements? Where is money handled as a JS number instead of decimal.js? Which mutations are missing an audit log or idempotency check? List findings only — don't fix anything yet.

A fresh context catches things the context that wrote the code cannot see.

**Step 6 — Commit.**

```bash
git add -A && git commit -m "feat(inventory): stock movement service"
```

Commit at the end of every step, not every phase. When a generation goes sideways — and one will — `git reset --hard` costs you fifteen minutes instead of a day.

---

## 6. Habits that matter more than prompts

**Clear context between phases.** A session that built the catalog will drag catalog assumptions into the orders module. `/clear` then re-read the relevant file.

**Point at files explicitly.** "Read `apps/api/src/modules/inventory/stock-movement.service.ts` first, then extend it" beats "add returns handling" every time.

**Ask for reasoning before rewrites.** When output looks wrong, `why did you model it this way?` often reveals you gave an ambiguous instruction. Rewriting without understanding just produces a different wrong answer.

**Never let it skip the tests.** If Claude says "tests are omitted for brevity," ask for them. The domain invariants in this system — reserved never exceeds on-hand, dispatched plus cancelled never exceeds ordered — are exactly what tests exist for.

**Run the concurrency test yourself.** Claude will write a test that confirms two orders sequentially. Ask specifically for `Promise.all` parallel requests hitting the same variant. That's the one that catches missing row locks.

---

## 7. Order of work

Work through `PHASES.md` in order. Don't skip ahead — Phase 6 (orders) assumes `applyMovements` from Phase 2 exists and is trustworthy.

Realistic pace with Claude Code, working evenings: Phase 0-2 in about two weeks, a usable system around Phase 7, production around Phase 11.

One extra habit without Docker: when Phase 2 goes wrong and stock numbers get messy, run `mysql -u root -p < db/reset.sql` then `pnpm db:migrate && pnpm db:seed`. Debugging a corrupted ledger is never worth it early on.
