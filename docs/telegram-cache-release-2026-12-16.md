# CMS cache incident registration — 16.12.2026

[Incident specification](telegram-incidents-specification-2026-12-16.md) ·
[Receiver contract](telegram-incidents-contract-2026-12-16.md) ·
[CMS source and rollback](https://github.com/re-actum/cms-back/blob/e6aaae81641a7c90b57356aaac7dffbf6cb14319/docs/cache-incidents.md).

Owner-approved Git-triggered rollout of `e6aaae8` over `21a2e9d` in both environments.
The preliminary migration number 003 was never deployed for this feature. The workbench
and review index migrations occupied 003 and 004. The ordered registry contains 93 entries.
The trigger updates the service and job images with the flag unset. The separate
migration job normally applies every pending ID. See the release deviation below. No old snapshots or drafts require migration.

| Environment | Before | Code revision | Build | Job execution | Applied |
|---|---|---|---|---|---|
| develop | 00722-cr6 | 00723-ht8 | 3a31fdcf-36dd-4ff8-8d44-4be4d39ff161 | cms-back-develop-migrate-kzn5f | 202612160005 |
| release | 00544-fxt | 00545-f6k | f67e2afe-6b8b-4d3a-98dc-33fad48a2fb9 | cms-back-release-migrate-f9wxl | 202611170001 (unplanned), 202612160005 |

## Release deviation

The scope was 202612160005 only. Checking the last successful migration ID did
not establish that all lower IDs were present. The preceding release execution
was scoped to 202612160004. The unrestricted runner used here also applied the
pending 202611170001 at 09:32:14 UTC. The release logs confirmed both IDs
for the same execution. The unexpected [older migration](https://github.com/re-actum/cms-back/blob/e6aaae81641a7c90b57356aaac7dffbf6cb14319/src/migrations/202611170001_create_public_cache_controls.ts)
runs CREATE TABLE IF NOT EXISTS for `cms_page_refresh_cache_controls` and the
runner records its receipt. No DROP or receipt reversal was attempted. The job
logs do not distinguish new table creation from a table already present.

After the change the database reported ready. Public capture, cache control,
wake tasks and the v2 cache protocol were unset. The incident flag change was
paused to verify the two entries, service configuration and the existing
migration code. No migration was run twice. For future scoped changes **inspect the
entire pending set before running anything**, compare it to the explicitly approved
IDs, and use an allowlisted job command that refuses any other ID. A previous
execution's highest ID, success status and image alone are not sufficient.

## Verification

Final readback: develop 00723-ht8, flag unset; release 00546-8ml, service
`CMS_CACHE_INCIDENTS_ENABLED=true`. Both on the expected commit with 100%
traffic and healthy /api/health and /api/ready (database ok). The release
migration and publication-effects job configuration hashes remained unchanged.
A template checksum difference after enabling was resolved by comparing the
actual revision fields: only the new environment key and CLI clientVersion
changed from 00545-f6k; same image. No errors or scan warnings were found for
00546-8ml at initial readback. No changes to cache delivery modes
(`no_store`, `absent`), scheduler, access, bot or public site; no content commands.

Production and test TypeScript compilations passed. All 162 focused tests and 14
isolated MySQL 8.0.43 scenarios passed, including reapplying the migration, an atomic
rollback on outbox failure, duplicate scans, multi-language grouping, normalisation
and the OFF path. Only the disposable loopback instance was used for incident tests.

The wider non-MySQL stale-refresh run passed 1,492/1,493. The single failure is the
controller list assertion in `admin-page-refresh-command.controller.spec.ts`. Both
the test (five entries) and `stale-refresh.module.ts` (eight, including the three
NextPilot controllers) were unchanged from 21a2e9d. Track separately; this is not
a passing full suite.

## Operational boundary

No real incident was induced. Only the release registration flag is authorised.
In `no_store` / `absent`, there is no active Next-only task lane to scan. Do not
enable the cache to test this source. When Next-only is separately activated, confirm
the active v2 worker, backlog and a real new event or controlled acceptance in a
test environment. Do not infer successful registration from an empty outbox.
Do not activate HTTP, the periodic API exchange or Telegram before receiver acceptance.
Reconcile active conditions and suppress stale history at activation.

Rollback with approval: remove only `CMS_CACHE_INCIDENTS_ENABLED` from the release
service. Leave the schema and evidence intact. For a code issue, revert the feature
diff on top of the current branch via the Git triggers with the flag off. No database
restore, deletion of history, replay of cache work or content publication.
