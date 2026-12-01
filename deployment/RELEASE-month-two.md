# Month-two release procedure

This is a prepared runbook, not a record of a deployment. Freeze and review the
source and security findings before creating an artifact. It targets the existing
`sud3naz/Damla` repository, Vercel project `damla`, `damla.website`, and existing
VPS API. No new project, domain, treasury, or mainnet access is implied.

## Prepare and verify

1. Run tests on the final reviewed snapshot. Record the commit and any approved
   working-tree changes. The source is not necessarily the same as Git HEAD.
2. From the checkout, with an existing parent directory and a **new** output
   directory outside the checkout, run:

   ```sh
   node scripts/prepare-release.mjs /absolute/path/to/new-release
   ```

   The script fails if the destination exists or is inside the checkout, an
   allowlisted file is missing or is a symlink, or the local Vercel binding is
   not the existing `damla` project. If interrupted, remove the incomplete
   output and start with a new directory. It reads only its explicit allowlists:
   API source, package files and service units/scripts; public site files,
   locale function and vendor assets. It never includes `.env`, database files,
   `.git`, `node_modules`, `social`, or other unlisted paths. The site receives
   only a minimal package descriptor and the three validated project identifiers;
   no Vercel credentials are copied. `api.tar.gz` and each constituent API and
   site file are recorded in `SHA256-MANIFEST.json`. A separate `evidence/`
   directory contains the explicitly listed proof, checklist and screenshots;
   `RELEASE.md` contains this runbook. They are hashed in the same manifest but
   excluded from the deployable API and site payloads. Equal input bytes produce
   the same archive and manifest. Review the inventory and hashes; preserve the
   manifest with the release. Secure the artifact even though it contains no
   intended secrets.
3. Confirm the authenticated Vercel account has access to the bound project,
   the GitHub publishing identity can write to the existing repository, VPS
   SSH and the public API work, and the service's Node version meets package
   requirements. Previously, VPS SSH and health requests timed out; do not
   publish the frontend until the backend and compatibility checks pass.

## API first

1. Inspect current service health, scheduled plans, timers, disk space and
   running version. Record the current Vercel deployment for frontend recovery.
   Keep `/etc/damla/env`, its mainnet enablement, exact pilot allowlist, 1 USDC
   configured pilot cap, and treasury settings unchanged. Verify these settings
   privately without printing secrets. The configured cap and allowlist must be
   checked against the actual deployment; documentation alone is not proof.
2. Make and verify a consistent SQLite backup using the existing
   `deployment/damla-backup.sh` on the VPS (SQLite online backup handles WAL).
   Preserve an access-controlled snapshot of the currently deployed source,
   package files and units. Do not copy or disclose environment secrets.
   Confirm the backup is readable and a recovery plan is available.
3. Transfer `api.tar.gz` and its reviewed SHA-256 to a fresh private staging
   directory, verify its hash there and extract there. Install dependencies in
   staging with `npm ci --omit=dev --no-audit --no-fund`. Confirm the staged
   files and dependencies match the reviewed release. Do not run the existing
   `deployment/deploy.sh`: its whole-checkout `rsync --delete` is unsafe here.
4. Stop `damla` briefly. Update only `/opt/damla/src`, the two package files,
   and the necessary staged dependencies, preserving `/etc/damla/env` and
   `/var/lib/damla` independently. Install reviewed service units and timers
   only if needed; preserve their existing state. Set ownership to `damla` and
   restart the service. Additive migrations run on startup. Verify systemd,
   local and public `/api/health`, logs, backups/watch timers and continued
   processing of existing XLM plans. Check old frontend → new API XLM quote and
   plan compatibility before proceeding. Verify new asset quote/identity and
   read-only wallet-list endpoints on testnet without exposing private data.
5. If checks fail, stop and investigate before publishing the site. Do not
   blindly restore an old database: transactions may have progressed on
   Stellar. Once a non-XLM plan has been activated, the old trigger may not
   understand its asset/path; prefer a reviewed forward fix or a verified
   compatible rollback that preserves all live plans and chain state.

## Frontend after API verification

1. From the artifact's `site` directory, use the authenticated Vercel CLI to
   create a preview in the existing bound project (`vercel deploy`). Verify its
   project and inspect the exact uploaded files. Check all pages, `/api/locale`,
   localization, XLM and selected-asset quote/identity/path checks, and My Plans
   against the updated API. Preview origin must be permitted by API CORS for
   these checks; do not widen production CORS or change gates without review.
2. Promote the reviewed artifact to production in the same project (`vercel
   deploy --prod` from `site`), then verify `damla.website` and `www` resolve to
   it, the public routes including `/plans.html` work, and the API and CORS
   respond. Check both the legacy XLM and new selected-asset flows and the
   connected-wallet My Plans view. Record the deployment URL and release hash.
3. Run the separately authorized real testnet Freighter flow for a fresh non-XLM
   plan, record the requested video and connected-wallet image, and verify the
   resulting purchase and cleanup hashes. Never expose keys or recovery words.
   A simulated signature and old XLM video do not meet this evidence gap.
   Conduct the separately planned ten-person usability study and document it.
4. Publish the reviewed source and evidence to the existing GitHub repository
   with an account that has confirmed write access. Do not accidentally include
   unrelated untracked files. Coordinate this with the site's deployment setup;
   a Git-triggered deployment could otherwise bypass the API-first order.

Mainnet remains subject to the existing pilot restrictions. A testnet proof,
frontend promotion, or this runbook does not authorize a public mainnet opening.
