# Playbook

Repeatable steps for building and releasing Quillrack, and later apps.

## Set up a Windows machine

1. Install Node 24 LTS or later, and Git.
2. Install the Microsoft C++ Build Tools with the "Desktop development with C++" workload. The 2019 edition (16.11) with SDK 10.0.19041 works.
3. Install Rust:

   ```powershell
   winget install --id Rustlang.Rustup -e
   ```

4. Open a new terminal, then run this in the repo:

   ```powershell
   npm install
   npm run tauri dev
   ```

`rust-toolchain.toml` pins the Rust version. rustup downloads it on first use.

## Which build to use

| Need | Command |
|---|---|
| Check that something works | `npm run tauri build -- --debug --no-bundle` |
| Measure performance | `npm run tauri build -- --no-bundle` |
| Make an installer | `npm run tauri build` |

Never measure performance on a debug build.

## Automated UI tests and benchmarks

These run inside a special build of the app, called `quillrack-harness`:

```powershell
npm run build:harness
npm run e2e
npm run bench -- startup
npm run bench -- typing json-10mb.json
```

- `npm run e2e` opens, edits, undoes and saves every file in `test-fixtures/`, then compares the bytes on disk. For this test only, `HARNESS_PROFILE=debug` with `npm run build:harness -- --debug` is much quicker to build.
- Run `node scripts/gen-bench-files.mjs` once before the first benchmark. The options are listed in `scripts/bench.mjs`.
- Benchmark one scenario at a time, with nothing else running and the window visible. Hidden windows are not drawn, so the timings would be wrong.
- Never automate the real open dialog, because a mistake there can edit your own files. The harness build takes file names from a new temp folder instead, and refuses anything outside it.
- Never ship a build made with the `harness` feature.

## Mistakes to avoid

- **Content security policy and CodeMirror.** CodeMirror adds its own style tag at run time, which a strict policy blocks. Tauri puts a nonce on the inline style tag in `index.html`, and `src/lib/editor/setup.ts` passes that nonce to CodeMirror. Do not add `'unsafe-inline'`, and do not remove that tag.
- **TypeScript 7.** `svelte-check` supports it only experimentally and needs an extra package, so the project uses TypeScript 6.
- **Git line endings.** `test-fixtures/` is marked `-text`. Without that, Git rewrites the fixtures on Windows.
- **App icons.** `npm run tauri icon` also creates iOS, Android and Microsoft Store images. Keep only the five files listed in `tauri.conf.json`.
