# Automatic updates for the Windows app

What happens to the installed JARVIS when code changes:

| Where the change is | What the installed app does |
|---|---|
| Edited locally, uncommitted | Nothing. Local packs (`npm run desktop:pack`) have no update channel, and a stable build refuses to stamp from a dirty tree. |
| Committed or pushed on a feature branch | Nothing. `ci.yml` runs checks on pull requests; it builds no installer and publishes nothing. |
| Merged or pushed into `main` | `release.yml`: lint, test, build → Windows installer → signed manifest → published. Installed copies find it within six hours, or at next start, or from **Settings → Check for updates**. |

## The pieces

```
GitHub (private source)                Update feed (HTTPS)              Garage PC
┌─────────────────────────┐            ┌──────────────────────┐        ┌──────────────────────────────┐
│ push to main            │            │ latest.json  (signed)│        │ JARVIS.exe (main process)    │
│  └ release.yml          │  publish   │ JARVIS-Automotive-   │ fetch  │  lib/updater.cjs             │
│     verify  (ubuntu)    │──────────► │   Setup-0.1.N.exe    │◄────── │   1 verify Ed25519 signature │
│     package (windows)   │            └──────────────────────┘        │   2 newer? same channel?     │
│     publish (ubuntu,    │                                            │   3 download, SHA-512, size  │
│       signing key here) │                                            │   4 install on safe restart  │
└─────────────────────────┘                                            │     or on quit (/S --updated)│
                                                                       └──────────────────────────────┘
```

* **`desktop/lib/updater.cjs`** — the updater. Node and Electron built-ins
  only (the shell ships no `node_modules`). Rules unit-tested in
  `desktop/updater.test.mjs`.
* **`latest.json`** — `{ keyId, payload, sig }`. `payload` is the manifest
  (product, channel, version, commit, installer name, size, SHA-512, date),
  `sig` an Ed25519 signature over its exact bytes. One file, so the signature
  and what it covers can never be out of step.
* **`desktop/update-keys.json`** — trusted public keys, committed, copied into
  `build-info.json` inside the asar at package time. The asar-integrity fuse
  means they cannot be swapped in an installed copy.
* **`desktop/scripts/stamp-build.mjs`** — writes `build-info.json` (channel,
  feed, commit, keys). Stable builds: clean tree only, no `test-` keys.
* **`desktop/scripts/sign-release.mjs`** — signs in CI; refuses a key that is
  not in `update-keys.json` and verifies its own output with the app's code.
* **`src/ui/Updates.tsx`** — Settings section: installed version and commit,
  available version, download progress, errors with Retry, and
  *Restart and install*.
* **`src/unsaved.ts`** — the page reports unsaved work (vehicle details being
  edited, notes not yet saved, test/finding forms, report edits, a recording
  being added, an import, an answer in progress, a typed message). While the
  list is not empty, *Restart and install* is disabled and the shell refuses
  it.

## Security

**What makes an update trustworthy is the signature, not the server.** The
private key exists only as a GitHub Actions secret, used in a job that installs
no npm packages. A compromised feed, DNS, proxy or mirror can at most withhold
updates: it cannot get a garage PC to run anything not signed by that key. Then:

* only a **strictly newer** version, on the **same channel** and product, is
  taken — no downgrade to an old vulnerable build, and test builds can never
  reach a stable install;
* the installer name is a bare file name (no paths), its size is capped at
  the signed size while it downloads, its SHA-512 must match, and it is
  hashed again immediately before it runs;
* the feed must be HTTPS (plain HTTP only on 127.0.0.1, for the local test),
  and may not carry credentials.

**No credentials in the app.** No GitHub token, API key or signing key is in
the installer, the asar or the config. The app needs none: it reads a
public-read feed (or a per-garage capability URL, below) and checks the
signature itself.

**Electron settings are unchanged.** Sandbox, context isolation, no Node in
the page, fuses, CSP — all as they were. The page gets four new IPC calls
(state, check, install, unsaved), each checked against the sender's origin
like the existing two.

**Not yet: Authenticode.** The installer is not code-signed, so Windows
SmartScreen warns on the *first manual* install, and Windows itself cannot
vouch for it. Silent updates are not affected (the Ed25519 check is ours). A
code-signing certificate (OV, or Azure Trusted Signing) is still recommended
before shipping to customers; it slots into the `package` job.

## Where installers are hosted (needs your decision)

Private GitHub Releases are **not suitable** for unattended updates: every
download needs a GitHub token, which would have to be inside every installed
copy, where anyone can extract it and read the private source repository.
electron-builder's own docs advise against it.

Options, best first for a commercial product:

1. **Protected hosting with per-garage URLs** (recommended). An object store
   (Cloudflare R2, S3, Azure Blob) holding the feed under an unguessable path
   per garage (`https://updates.example.com/g/<random-128-bit>/stable/`), set
   in that PC's `%APPDATA%\JARVIS\jarvis-desktop.json` as `update.feed`.
   Revoke a garage by removing its path. Optionally a small Worker in front for
   logging and per-garage rollout. CI uploads with a bucket-scoped key held in
   a GitHub secret. Needs: a storage account, and a change to the `Publish`
   step (an `aws s3 cp` / `wrangler r2 object put` instead of `gh release`).
2. **A separate public "releases only" GitHub repository** (what
   `release.yml` does today). Free and simple; source stays private. But
   anyone with the URL can download the installer, which contains the built
   interface (minified JavaScript) — never the bridge or any key. Feed URL:
   `https://github.com/<owner>/<releases-repo>/releases/latest/download/`.
3. Authenticated update service with per-install tokens (OAuth device flow,
   token in Windows DPAPI via `safeStorage`). Strongest, and the same sign-in
   the production backend will need (desktop/README.md); worth doing then,
   not before.

The client works with all three unchanged: it only needs an HTTPS base URL.

## One-time setup (your approval and credentials)

1. **Signing key.** On a trusted machine, outside the repo:
   ```bash
   node desktop/scripts/update-keygen.mjs --id=release-2026 --private-out=$HOME/jarvis-update-signing.pem
   gh secret set JARVIS_UPDATE_SIGNING_KEY --repo ghostthedegen/jarvis-automotive < $HOME/jarvis-update-signing.pem
   ```
   Commit the changed `desktop/update-keys.json`. Move the `.pem` to offline
   storage (a password manager or encrypted USB); it is the key to every
   installed copy.
2. **Hosting.** Choose an option above. For option 2: create the public
   repository, then a fine-grained token with *Contents: read and write* on
   that repository only, and `gh secret set UPDATE_RELEASES_TOKEN`.
3. **Variables.** `gh variable set UPDATE_FEED_URL`, `UPDATE_KEY_ID`
   (`release-2026`), `UPDATE_RELEASES_REPO`. Until `UPDATE_FEED_URL` is set,
   pushes to main run the checks only.
4. **`main` on GitHub.** `origin` has no `main` yet, and the local `main`
   tracks the original upstream. Create `main` on origin from the branch you
   approve, and make it the default branch (Settings → General), so pull
   requests target it.
5. **Branch protection.** This repository is private on the free plan, where
   GitHub refuses branch protection and rulesets (`403 Upgrade to GitHub Pro`).
   With GitHub Pro (or by making the repo public, not advised):
   ```bash
   gh api -X PUT repos/ghostthedegen/jarvis-automotive/branches/main/protection --input - <<'JSON'
   { "required_status_checks": { "strict": true, "contexts": ["Lint, test, build"] },
     "enforce_admins": true,
     "required_pull_request_reviews": { "required_approving_review_count": 1 },
     "restrictions": null, "allow_force_pushes": false, "allow_deletions": false }
   JSON
   ```
   Pro also enables a protected *environment* for the publish job (required
   reviewer before each release, secrets scoped to it) — recommended: add
   `environment: updates` to the `publish` job and move both secrets there.
   With one account, "review" is you approving your own pull request; GitHub
   requires a different reviewer for approvals to count, so either set the
   approval count to 0 and rely on the required check, or add a second account.
6. **First install.** Install a stable build from the feed once by hand; from
   then on it updates itself. The existing development build (`JARVIS-Dev`)
   never updates and keeps working as before. Both use `%APPDATA%\JARVIS`.

## Where data lives, and why updates keep it

| What | Where | Touched by an update? |
|---|---|---|
| Program | `%LOCALAPPDATA%\Programs\JARVIS` | replaced |
| Saved cases, vehicle records, reports, settings, history | `%APPDATA%\JARVIS\Local Storage` (the page's localStorage for `app://jarvis`) | no |
| Desktop config, logs | `%APPDATA%\JARVIS\jarvis-desktop.json`, `…\logs` | no |
| Downloaded updates | `%LOCALAPPDATA%\ai.jarvis.automotive-updates` | pruned to the latest |

The installer's update mode (`--updated`) is electron-builder's: it replaces
the program folder and never runs the data-removal path; `deleteAppDataOnUninstall`
is false besides. Before installing, the shell flushes the page's storage to
disk. The origin (`app://jarvis`) and profile name never change between
versions, so the new version opens the same data.

Back up `%APPDATA%\JARVIS` before the first update on a customer PC anyway: it
is the only copy of their cases.

## Failure and recovery

* **Feed down, slow, or wrong** → logged in `%APPDATA%\JARVIS\logs\main.log`,
  shown in Settings with *Retry*; JARVIS works as before. Checked again in six
  hours.
* **Download interrupted** → the partial file is deleted; next check starts
  again. A verified download is kept and reused across restarts.
* **A bad release reaches main** → do not delete the release; push a fix (or
  a revert) to `main`. It gets a higher version and replaces the bad one on
  every PC. Versions only go up, so rolling back *is* rolling forward.
* **An installed copy is broken** → reinstall the previous installer by hand
  from the release history; data in `%APPDATA%\JARVIS` is kept.
* **Restart refused** → Settings lists what is unsaved (including cases that
  failed to save to disk). Save or finish it, or close JARVIS: closing installs
  too.
* **Installer could not start** (antivirus, access denied) → logged, Settings
  shows the error, the update stays downloaded and *Restart and install* can
  be tried again. JARVIS does not exit unless the installer really started.
* **A newer fix is published after an update was downloaded** → the next check
  downloads the fix and replaces the pending one before it is installed.

### Rotating the signing key (planned)

`sign-release.mjs` signs only with a key listed in the `update-keys.json` of
the commit being released, so rotation is two releases:

1. Generate the new key (`update-keygen.mjs`); commit `update-keys.json` with
   **both** keys. That release is still signed with the old key (keep
   `UPDATE_KEY_ID` and the secret as they are). Installed copies accept it,
   and from then on trust both keys.
2. Once PCs have taken it, set the secret and `UPDATE_KEY_ID` to the new key,
   remove the old key from `update-keys.json`, and release.

### If the signing key leaks

Assume an attacker can now sign updates every installed copy will accept, and
can race any fix with a higher version. Rotation through the feed cannot be
guaranteed to win that race. So: take the feed offline (or move it), rotate
the key as above as fast as possible, and **reinstall by hand** on any PC you
cannot confirm took the rotated release first. This is the case a hardware-
backed key (an HSM or a cloud KMS signing on CI's behalf) and an Authenticode
certificate would protect against; both are worth having before many PCs.

### Data format and going back

Updates keep `%APPDATA%\JARVIS` byte for byte, but a newer JARVIS may rewrite
what it stores (cases are stored as `jarvis.cases.v1`; a v2 would be a
migration). An older JARVIS reinstalled by hand might then not read it. Rules
for future changes:

* Never change a stored format in place: write a new key (`…v2`) and keep
  reading the old one, so an older build still finds its data.
* Before installing an older version by hand, copy `%APPDATA%\JARVIS` aside.
* After a manual rollback the feed still offers the newer version, and the
  rolled-back copy will download it again. Publish a fixed release (higher
  version) rather than relying on a rollback staying put.

### Backups

Cases exist only on the PC. Until there is a server copy, back up
`%APPDATA%\JARVIS` (with JARVIS closed) regularly — at least before the first
automatic update on each customer PC. Restore by closing JARVIS and copying the
folder back.

## Testing

* `npm test` — the updater's rules, the signer, the stamp guard.
* `npm run desktop:update-test` (WSL, with Windows next door) — the real thing
  on Windows: install a baseline, then update failures and successes, data
  survival, bridge and Claude after updating, restart refused while unsaved.
  Uses a separate "JARVIS Update Test" identity and profile; never touches the
  installed JARVIS. It refuses to start if a test install already exists,
  checks each build's identity and each installer's product name before
  running it, installs only into `Programs\JARVIS-Update-Test`, uninstalls only
  what it installed there, and checks that JARVIS, JARVIS (Dev) and
  `%APPDATA%\JARVIS\Local Storage` are unchanged afterwards
  (`desktop/scripts/test-guard.mjs`). It leaves its own build in
  `release/win-unpacked`, which `desktop:install-dev` refuses: run
  `npm run desktop:pack` before installing JARVIS (Dev). See the header of
  `desktop/scripts/update-test-win.mjs`.
* Packaging refuses a stale interface: `npm run build` records what `dist/` was
  built from (`dist/build-manifest.json`: commit, source fingerprint, a hash of
  every file), and `pack.mjs` checks it against the source as it is now.
