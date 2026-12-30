# ActVox fork release notes

Fork-only entries that previously lived at the top of CHANGELOG.md. Upstream owns CHANGELOG.md; this file is ActVox-owned so upstream integrations never conflict with it.

## [Unreleased] - 2026-12-30

### Added
- **Owner passkeys**: the owner can sign in to the dashboard with a passkey (Face ID, Touch ID, a security key), next to the owner token and the sign-in link. A passkey opens the same owner session: 24 hours, ended by "Sign out everywhere". The server verifies WebAuthn with `@simplewebauthn/server` 14.2.1. New files `src/commands/serve-http-passkeys.ts` and `serve-http-passkey-challenges.ts`.
- **Connection state of each agent**: `GET /admin/api/agents` returns `connection` (`connected`, `never`, `signed_out`, `idle` or `revoked`) and `sign_in_ends_at`. A browser client follows its tokens. A machine client or an API key follows its last use: 30 days.

### Fixed
- **Browser clients were signed out every 30 days**: `render.yaml` starts the server with `--token-ttl 2592000` (30 days), and the refresh token also lived 30 days. Both ended in the same second. A client that renews only after its access token ended could never renew. A refresh token now lives at least 30 days and at least twice the access lifetime of its client, up to 180 days. With the production value it lives 60 days. Each renewal moves both ends forward. The access lifetime and the granted scopes do not change.
- **A client with write folders could not read its own agent job**: `get_agent_job` has the scope `agent`, not `read`, so the folder rule refused it, although the same client could start the job with `submit_agent`. It is allowed now. The handler still answers only the client that owns the job.
- **The dashboard on a phone and with a keyboard**: a phone in landscape has the phone layout and keeps out of the camera area. A tablet has controls of 44 px. Escape in an open list closes only the list. The focus stays in a dialog after a request and then goes back to the control that opened it. A question before a client is deleted comes into view. The log starts at its top after Next. Names, chosen values and the sign-in command are never cut. A write that still runs shows "Waiting", not an error. While a person types on a phone, the tab bar leaves, and no row shows above the capsule in Safari.
- **The brand fonts of the dashboard load again**: Fontshare changed its stylesheet, so the pinned link was refused and every browser showed a system font. The fonts now come from `os.actvox.com/fonts/v1`.
- **Limits of the owner sign-in count an IPv6 caller by its /56 network**, not by one address (`src/commands/serve-http-client-network.ts`).

### Security
- **The passkey row is a reserved config key** (`admin.passkeys.`): `gbrain config set` refuses it, also with `--force`, because a local shell is not proof of the owner. `gbrain config unset admin.passkeys.v1` still works.
- **Each passkey is bound to the owner token** with an HMAC tag. A row that somebody writes with raw SQL opens nothing without the owner token. A new owner token ends every passkey.
- **A change of the row runs in one transaction under a lock**, so two servers during a deploy, or `config unset` in another process, cannot bring back a removed passkey.
- **Anonymous passkey requests have their own limits** (60 requests and 10 refused sign-ins per minute) and store nothing on the server. They cannot use up the limit of the owner token or of the sign-in link.

### Operator notes
- No schema migration and no new environment variable. Passkeys live in one row of the `config` table, `admin.passkeys.v1`. The row holds public keys and no secret.
- Passkeys work only when `GBRAIN_PUBLIC_URL` is an `https` address with a host name. They belong to that host name: if the host name changes, then the owner must add new passkeys.
- To add a passkey, sign in with the owner token or a sign-in link, and add it within 15 minutes. A brain holds at most 10 passkeys.
- **If a device with a passkey is lost**: sign in another way, remove its passkey, then use "Sign out everywhere". Removal stops new sign-ins. It does not end a session that is already open on the device.
- **To remove all passkeys at once**: run `gbrain config unset admin.passkeys.v1` on the brain host, then use "Sign out everywhere" or restart the web service. This command also repairs a row that the server cannot read. The server reads the row again for each request.
- **If the owner token leaked**: set a new `GBRAIN_ADMIN_BOOTSTRAP_TOKEN` and restart the web service. This ends every session and every passkey, also one that a thief added. Then sign in with the new token and add the passkeys again. The old passkeys leave the row with the first new one.
- Passkeys need a stable owner token. If `GBRAIN_ADMIN_BOOTSTRAP_TOKEN` is not set, then the server makes a new token at each start, and the passkeys end with each restart. Render sets it.
- A person with raw SQL access to the database can still delete the row, or put back an old copy of it. An old copy can bring back a removed passkey while the owner token stays the same. After a lost device and a suspected database leak together, change the owner token.
- **Check once after the deploy which address the limits count.** `GBRAIN_HTTP_TRUST_PROXY` is `1`, and the host name goes through Cloudflare and Render, so the server may see an edge address instead of the caller. Send `GET /admin/passkeys/status` from two different networks (for example Wi-Fi and a phone network) within one minute and read the `RateLimit-Remaining` header. If the second network continues the count of the first, then both share one limit: set the variable to the real number of proxies. Then repeat the request with a made-up `X-Forwarded-For` header. If the count starts again at the full limit, then the number is too high, because a caller can choose its own address.
- Owner sessions and sign-in challenges live in the memory of one web process, as sessions did before. During a deploy a sign-in can fail once: try again. Run one web instance.
- The refresh fix applies to tokens issued after the deploy. A client whose two tokens already end together must sign in one more time, unless it renews before that moment.
- The server writes an audit row (`access_admin` in the request log) for each added, renamed and removed passkey and for each passkey sign-in.

### Integration tooling
- `scripts/actvox/package-pins.json` also keeps the two fork-only dependencies, `@simplewebauthn/server` and `reflect-metadata`, when an upstream integration replaces `package.json`.
- `test/actvox-passkeys-compiled.serial.test.ts` runs the passkey code in a compiled binary. The library fails to load there without `reflect-metadata` first, and plain Bun does not show it.

## [0.60.715.0] - 2026-11-14

**ActVox integration of upstream garrytan/gbrain v0.60.715.0** (`a7cf37aa7116fed33a38d089b961d06739274258`). It contains the v0.60.428.0 integration (PR #35), which was never merged.

### Operator notes
- Schema goes from v189 (production) to v310: 121 new migrations (v190-v310). They apply on the first `initSchema()` of the new code, so stop every old writer and job producer first. They are roll-forward only: verify a database backup and a private restore before the cutover. Data-changing ones after v269: v282 (member read access: new tables, config rows), v292 (stamps `released_at` on finished worktree refreshes), v296 (copies applied ingest captures into a new table), v309 (writes `access.serves_derived`). No migration drops a column or table that holds page, chunk or embedding data, and none forces a chunk re-embed.
- v275 turns on row level security for every gbrain table that lacked it, and v278 / v281 make the writer fences and derived-state triggers fail closed for a role that neither owns the tables nor bypasses RLS. Before the cutover, confirm that the role in `DATABASE_URL` / `GBRAIN_DIRECT_DATABASE_URL` owns the gbrain tables or has `BYPASSRLS`.
- **Bun 1.4.4 is now required** (upstream v0.60.468.0): below it every command except `--version` exits at startup. The fork pin moves from 1.4.2 to 1.4.4 in `.mise.toml`, `render.yaml` (all four services) and the two fork workflows. A service built with the old pin would not start.
- A Postgres connection to a non-local host now uses TLS unless the URL opts out (v0.60.653.0). Supabase accepts TLS; check that no production URL carries `sslmode=disable`.
- OAuth access tokens last at most 90 days (v210 clamps stored lifetimes). `--token-ttl 2592000` in `render.yaml` is inside the cap.
- MCP results are capped at 1 MiB over HTTP (`mcp.max_result_bytes_http`): a larger read returns `result_too_large`, and `fetch` of a page over 256 KB returns a window.
- Existing OAuth clients keep their stored surface. New memory-reader, memory-writer and coding-agent grants are listed on the full MCP surface.
- Required checks on `master`: `slow-eval-longmemeval` no longer exists upstream; remove it. `test-status` and `serial-tests (N)` report only from a full run (`full-ci` label, or dispatch `test.yml`).

### Integration tooling
- Hosted runner labels on the new upstream workflows `harness-check.yml`, `skill-resolver-bench.yml`, `upgrade-matrix.yml`, and on new jobs in `convergence-nightly.yml`, `native-locks.yml` and `scale-tier.yml`. `nightly-watch.yml` watches the Upstream Watcher, Stable daily and Upgrade matrix.
- Upstream's new core world-reads ratchet (GBRA-248) gets two baseline rows for the fork-only `src/core/search/operational-memory.ts`.
- The function-size ratchet now needs an issue id for a raised row: the `runExtract` row carries `garrytan/gbrain#5904`.
- Fork delta vs upstream: 140 → 141 paths.

## [0.60.428.0] - 2026-10-25

**ActVox integration of upstream garrytan/gbrain v0.60.428.0** (`ccce3b49aa347b4123355086f836f05eca4dcd2f`).

### Operator notes
- Schema goes from v189 to v269: 80 new migrations (v190-v269), and v163's trigger function now pins `search_path`. They apply on the first `initSchema()` of the new code, so stop every old writer and job producer first. Some rewrite data: v191 deletes alias rows whose source is gone, v202 converts legacy token grants, v210 clamps stored OAuth token lifetimes, v218 strips legacy per-file maps from persistence manifests, v221 backfills `content_chunks.embedding_pending_since` for unembedded chunks, and v224 copies retrieval telemetry from `pages` to the new `page_retrievals` table. They are roll-forward only: verify a database backup before the cutover.
- Upstream raised the secure Bun floor to 1.4.4 (`SECURE_BUN_VERSION`, Brotli CVE-2026-111497). The fork still pins Bun 1.4.2 in `.mise.toml`, `render.yaml` and `actvox-delta.yml`; gbrain starts, and doctor warns. Doctor goldens also need Bun 1.4.4.
- Paid CI lanes use upstream's switch: set the repository variable `GBRAIN_PAID_LANES=0` to keep Tier 2, the hermes paid leg and the OpenCode credentialed lane off.
- Upstream's Test workflow runs a cheap tier on pull requests. `test-status` and `serial-tests (N)` report only from a full run: add the `full-ci` label, or dispatch `test.yml` and `e2e.yml` on the branch. The `slow-eval-longmemeval` job no longer exists, so remove it from the `master` required checks.

### Upstream absorbed these fork patches (fork copies dropped)
- The paid-E2E opt-in in `e2e.yml` and `heavy-tests.yml` (upstream #5903, `GBRAIN_PAID_LANES`).
- The patterns child-outcome helper (`outcome !== 'completed'` upstream), the `git-remote.ts` flag aliases (upstream `git-transport.ts`), the gateway-chat test reset and the `cjk.test.ts` tail.
- The `.gitignore` `.gstack/` line: upstream's `.gstack/*` covers local state and now tracks `pregate.json` and `ship-policy.json`.

### Integration tooling
- Every new upstream workflow gets the hosted runner labels; `nightly-watch.yml` also watches the Upstream Watcher.
- `actvox-delta.yml` installs through `scripts/ci-bun-install.ts`.
- The llms-full budget is 801000 bytes (upstream's bundle is 799964 of 800000; the fork CLAUDE.md paragraph adds 419).
- Fork delta vs upstream: 137 → 140 paths (11 new workflow label swaps; 10 dropped patches).

## [0.60.32.0] - 2026-10-03

**ActVox integration of upstream garrytan/gbrain v0.60.32.0** (`48ed5e8233f617479df989998560840747af0425`).

### Operator notes
- Schema migrations v187-v189 apply on first start. v187 adds the fact-relink table and an index (`CONCURRENTLY` on Postgres). v188 adds a unique facts index; production was pre-checked and has 0 duplicate groups. v189 queues credential reprojection for pages that contain a private-key block; production has 0 such pages. They are roll-forward only, so take a verified database backup before deploying.
- Upstream's security fix wave (credential redaction, credential-safe chunking, private Google files) is included.

### Upstream absorbed these fork patches (fork copies dropped)
- whoami / `gbrain://capabilities` transport from the verified principal (fork PR #30, upstream #5899).
- Native CI scope on large or capped PR file lists (upstream #5900) and `ci:local` on macOS (upstream #5901).
- The retired-phrases guard read and the `brain-resolver` env restore, which upstream fixed the same way.

### Integration tooling
- The upstream-merge resolver no longer runs generators while residual conflicts remain.
- The operational-memory reference entry moved to `docs/operations/actvox-fork-modules.md`, so the upstream key-files doc stays byte-identical.
- Fork delta vs upstream: 161 → 137 paths.


## [0.60.27.2] - 2026-10-02

**Upstream releases now integrate without hand-resolving generated files, and the fork's divergence from upstream is measured on every change.**

### Added
- One integration command, `scripts/sync-from-upstream.sh` (the scheduled watcher runs the same script). It merges in a temporary worktree, so your checkout is never touched. It resolves version stamps, bundles, plugin trees, goldens, dependency security pins, ratchet ceilings, the dashboard build and the fork's CLAUDE.md paragraph by policy, then reruns the generators. Integrating the latest upstream release this way needed no hand resolution.
- `scripts/actvox/check-delta.ts` and the `ActVox fork delta` workflow fail a change that edits an upstream-owned file without a reviewed line budget in `scripts/actvox/patch-inventory.tsv`.

### Fixed
- The upstream watcher can push again. It uses a GitHub App token, and a conflict the policy cannot resolve fails the run and updates one issue, instead of passing silently.
- `gbrain extract --source db --from-meetings` reports failed timeline batches with the first error and still prints the `--json` result before exiting non-zero, matching upstream.

### To take advantage of v0.60.27.2
An org owner creates the watcher GitHub App and sets `ACTVOX_UPSTREAM_APP_CLIENT_ID` (repo variable) and `ACTVOX_UPSTREAM_APP_PRIVATE_KEY` (repo secret), as described in `docs/operations/fork-upstream-production-branching.md`. Until then the watcher fails with a message naming the missing credential. No runtime, migration or permission change.

## [0.60.27.1] - 2026-10-02

**Agents now see their real connection type when they ask the Team brain who they are.**

### Fixed
- `whoami` and the `gbrain://capabilities` resource report `oauth` or `legacy` from the identity the server verified, not from the shape of the client id. An OAuth client registered by hand with an id that does not start with `gbrain_cl_` was reported as a legacy token, and `whoami` hid its client id, write source and federated read grant. A legacy token named like an OAuth client id was reported as OAuth. Both cases now report correctly, on both surfaces.

### To take advantage of v0.60.27.1
Deploy this ActVox fork release. No migration, configuration or permission change is needed. Agents connected through a hand-provisioned OAuth client see `transport: oauth` with their grant on the next `whoami` call or capabilities read.


## [0.60.27.0] - 2026-10-02

**ActVox integration of upstream garrytan/gbrain v0.60.27.0** (`ad7900d8dcd221e22b885fef0f4030b73a1d69c9`).

### Operator notes
- Schema migrations v179-v186 apply on first start: v179 builds two request indexes (`CONCURRENTLY` on Postgres), v180/v182 add columns, v183 touches persistence-brain state, v184-v186 add empty tables. They are roll-forward only; take a verified database backup before deploying.
- Upstream advises upgrading the service that runs the persistence consumer before connector hosts.
- Upstream now requires Bun >= 1.4.0 (`engines`); the fork's Bun 1.3.x CI legs were retired. Render already builds with Bun 1.4.2.

### Preserved ActVox patches
- Render topology and ops docs, operational-memory ranking policy and its call sites, federated/team `extract` fixes (`runExtractDbCore`), the asynchronous worker-diagnostics watchdog, the ActVox dashboard brand and theme, the fork's `ubuntu-24.04` runner policy, and the dependency security pins (`marked`, `@hono/node-server`, `fast-xml-parser`).

### Dropped because upstream now covers them
- Fork `scripts/native/setup-toolchain.ts` mirrored downloader (upstream ships the same Zig community-mirror, size-bounded, sha256-verified download) and its unit test.
- Fork double-FATAL guard in `test/postgres-engine-singleton-lifecycle.test.ts` (upstream's `!socket.writableEnded` guard covers the same race; 15/15 repeat runs pass).

## [0.60.17.0] - 2026-10-01

**The Team brain dashboard gains ActVox branding, light and dark themes, and clearer request monitoring on desktop and mobile.**

### Added
- ActVox logos, browser favicon, and touch icon identify the Team brain. The theme initially matches your system preference, then remembers the stored theme and any choice you make.
- Filter incoming requests by result, search by agent or operation, and inspect a request without leaving the dashboard. Mobile navigation keeps every admin page accessible.

### Fixed
- The live activity stream retries transient interruptions. Refresh restarts a disconnected stream; leaving the dashboard closes its connection.
- Unavailable statistics show an explicit error instead of healthy-looking zeroes. Failed refreshes retain the last successful snapshot with a stale-data notice.
- Metric labels distinguish registered clients from live connections and describe rolling 24-hour request counts and token expiry.

### To take advantage of v0.60.17.0
Deploy this ActVox fork release and reload `/admin/`. The UI adds no database migration or permission changes. Cabinet Grotesk and Switzer load through Fontshare's hosted CSS; system fonts remain available when that service is unreachable.

## [0.60.16.0] - 2026-09-30

**Team brains gain the current upstream memory and permission safeguards while keeping source-specific extraction and operational search policies.**

This release integrates upstream 0.60.15.0 into the production fork. Agents can use the newer retrieval and context tools, and the shared server retains the team's deployment layout, database-backed extraction jobs, and canonical operational pages. Canonical-page suggestions now pass through the same visibility and source checks as other search results. Image results also remain available when the text embedding provider is unavailable.

The upgrade crosses database and job-authority changes. Back up the database and managed files, verify a restore, and stop all old servers, workers and job producers before migration. Keep them stopped until every writer uses the new version. Rolling the executable back alone is not a database rollback.

| Area | Behavior |
| --- | --- |
| Operational recall | Canonical pages obey source grants and current page-read rules |
| Database extraction | Team jobs retain source scope and precise extraction watermarks |
| Builds | Local and hosted executable builds use pinned Bun 1.4.2 |

## To take advantage of v0.60.16.0

1. Read the intervening migration instructions, especially `skills/migrations/v0.49.0.0.md`, `v0.50.0.0.md`, `v0.51.0.0.md` and `v0.60.5.0.md`.
2. With the verified backup and old writers stopped, run the new executable's `gbrain apply-migrations --force-schema --yes`. Inspect legacy job authority and managed-writer state before resuming automation; do not bulk-grant or replay historical jobs.
3. Verify `gbrain stats`, representative source-scoped retrieval, a durable write/read, and worker health after restarting the coordinated release.

### Itemized changes

- Preserve the fork's HTTP origin checks, extraction adapter, lock handling, schema-pack lookup and production topology while integrating upstream.
- Route policy-selected search candidates through the current visibility and source-grant checks.
- Retain successful multimodal vectors when text embeddings fail.
- Make the local CI inventory agree with the no-key E2E lane and keep the shell guard compatible with macOS Bash.
- Keep watchdog termination independent of a blocked main thread or stderr pipe, with bounded diagnostic writes.
- Build the Linux test executable in an isolated container volume so a Mac build cannot contaminate the release gate.

