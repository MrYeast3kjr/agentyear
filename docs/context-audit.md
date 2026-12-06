# Context Audit Protocol

Run this protocol only when explicitly asked to audit or prune agent-facing docs (`AGENTS.md`, skills, rules, architecture/spec markdown).

1. **Inventory.** List every doc, rule, and skill file with its byte size. Classify every claim into:
   - Restates code, scripts, or types (delete).
   - Mechanically enforceable (convert into a type, lint, check, or test, then delete the prose).
   - Irreducible judgment call (candidate to keep, only if concise).

2. **Prune and enforce.** Move enforceable rules into CI, types, lints, or tests first. Delete dead prose and shrink root instructions to only what automated checks cannot catch.

3. **Blinded ablation eval.** Before keeping remaining prose:
   - Pick 1 to 2 representative real tasks from this repo with an objective rubric and stress tests.
   - Pre-register a prune rule before running (for example: drop the larger text set unless its median beats the smaller set by at least 2 points).
   - Run 3 fresh isolated replicates per condition on clean commits that differ only in the text under test:
     - **A:** full current instructions/skills.
     - **B:** domain-only instructions.
     - **C:** minimal root instructions only (no extra docs or skills).
   - Audit transcripts for leaks (which files were actually opened vs sitting in the system prompt).
   - Grade blinded diffs and built artifacts only (strip branch names, SHAs, and notes) using a separate judge model plus automated probe tests.

4. **Report and lock in.** Report the scorecard, which docs were never opened, and where extra text helped or hurt. Delete everything that fails the pre-registered prune rule. Convert recurring failure modes into tests or lints, never new prose.
