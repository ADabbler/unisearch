# AGENTS.md

## Implementation

- Base changes on confirmed requirements or reproducible defects. Inspect the relevant code and tests before editing; clarify requirements or acceptance criteria when they are unclear.
- Keep normal execution paths simple and complete. Reuse existing implementations, dependencies, and platform conventions; add custom logic or abstractions only when requirements justify them.
- Validate external inputs where they enter the system. Trust established internal types; do not add redundant validation or recovery paths for hypothetical failures.
- Expose failures explicitly and fix their causes. Do not swallow errors, silently degrade behavior, or use defaults or success results to conceal invalid data.
- Deliver complete, runnable code. Remove dead code and obsolete compatibility branches; preserve backward compatibility only when explicitly required.

## Code Conventions

- Use strict TypeScript and ESM with NodeNext resolution. Relative imports use `.js` extensions; type-only imports use `import type`.
- Edit source files and rebuild. Do not hand-edit or commit generated files under `dist/` or `.test-build/`.
- Route interface text through the existing typed messages in `src/i18n/`, maintaining Chinese and English together. Preserve provider content in its original language.
- Keep filesystem and subprocess behavior portable across Linux, macOS, and Windows. Use Node path utilities and pass subprocess arguments as arrays.

## Commands

Use Node.js 24 or newer and npm. Install locked dependencies with `npm ci --ignore-scripts`.

- `npm run typecheck`: Type-check source and tests without emitting files.
- `npm run build`: Compile source into `dist/`.
- `npm test`: Clean build outputs, compile source and tests, and run `node:test`.
- `npm run format:check`: Check repository formatting with Prettier.
- `npm run check:package`: Build, inspect package contents, and verify an isolated installation.
- `npm run check`: Run the complete CI check sequence.

## Verification

- Run checks that cover the changed behavior and risk. Test supported flows, reachable failures, and reproducible defects. Remove tests and fixtures dedicated to retired behavior, including tests that check for the absence of retired interfaces.
- Cover shared behavior centrally and exercise representative flows through the CLI. Keep provider tests focused on each provider's requests, responses, and policies. Combine cases that exercise the same behavior and can share setup and assertions.
- Assert exit codes, output channels, structured fields, and filesystem effects where they define the contract. For human-readable output, check required information, preserved source content, and meaningful syntax. Match exact wording only when callers rely on it. Use a full-output fixture only when the contract covers the complete output and focused assertions cannot express it clearly.
- Use temporary configuration and local fixtures for automated tests. Real provider calls require explicit authorization; never use personal credentials or configuration implicitly.
- Report only checks actually run and any remaining gaps. Repeat passing checks only when subsequent changes or unresolved concerns warrant it.

## Documentation, Comments, and CLI Text

- Write for the intended reader and task. Include implementation details only when they help that reader act or understand the behavior.
- State current behavior directly. Replace outdated descriptions and update both language versions of affected documents; omit session narration, editing history, and appended corrections or change summaries.
- Document non-obvious behavior, failure conditions, and constraints where readers need them. Make the next action clear when readers need to continue or correct a request. Do not restate code or duplicate explanations across files.
- Keep `skills/unisearch/SKILL.md` focused on command selection and essential workflows; refer to `--help` for option details.
- Use comparable commands in this project as a reference for CLI wording and layout. Reuse shared messages where they describe the same behavior.
- Explain CLI option purpose, units, defaults, allowed values, and service scope where needed for correct use. Keep names and terminology consistent across equivalent options, help, errors, and result labels.
- Omit empty optional output sections and redundant absence messages. Preserve meaningful empty JSON values and information needed to judge success or failure.

## Git

- Commit or push only when explicitly requested.
- Keep each commit cohesive and verifiable. Split unrelated changes; include the code, tests, and documentation needed for the same goal together.
- Before committing, review the diff and inspect `git log -n 5 --oneline` for the repository's message style. Use `<type>(<scope>): <description>` by default.
