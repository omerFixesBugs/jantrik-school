# Device log import (follow-up, 12 Dec 2026) — Tier C

The owner (12 Dec 2026): "Device logs import: upload a CSV/Excel attendance file exported from any
device (fallback for devices without ADMS), with a preview and duplicate check."

Tier C: a new `SECURITY DEFINER` function that writes `device_punches`, and a change to who may
write that table. Decisions: [decisions-pending.md](../decisions-pending.md) → Device log import
(DI-1 …).

## The write path (least privilege)

`device_punches` is immutable and `jantrik_app` has no INSERT on it. The import does not change
that. One new definer function:

- **`import_store_punches(p_device_id, p_file_name, p_file_sha256, p_now, p_rows, p_rows_total,
p_skipped)`**, owned by `jantrik_ingest` (the role that already owns the punch inserts, with
  INSERT on `device_punches` and no login), pinned `search_path = pg_catalog, public, pg_temp`,
  EXECUTE for `jantrik_app` only (not PUBLIC, not the receiver's login).
- **The institute and the person come only from the verified request context**
  (`app_current_tenant_id()`, `app_current_user_id()`); without both it raises 42501. The device
  id is a parameter, checked inside: an active device of the context's institute, locked
  (`FOR NO KEY UPDATE`, as the receiver locks it), else `IMPORT_DEVICE_NOT_FOUND` (another
  institute's device is refused the same way as a missing one).
- **It writes only what an import needs:** the batch row (`device_log_imports`: the institute,
  the person and the counts come from the function, so the app cannot forge them; the app has
  SELECT only), then the punches, each with `import_id` = that batch, through the same dedupe key
  as received punches (`ON CONFLICT (tenant_id, device_id, device_user_id, device_time) DO
NOTHING`). Each row's `punched_at` and `local_date` are computed in SQL from the device time and
  the institute's time zone; rows outside the import window (the last 30 days with today, 5 minutes ahead), flags
  other than `OUTSIDE_HOURS`, IDs not in the device-ID format and repeated rows are refused.
- **Nothing else changes for the roles:** no new role, no new `.env` line, no new grant to
  `jantrik_app` on `device_punches` (its column UPDATE list stays; `import_id` is not in it), the
  receiver's login cannot run the new function. `jantrik_ingest` gains INSERT and SELECT (id) on
  the batch table, used only inside the function, under `tenant_isolation`.

## Tables

- **`device_log_imports`** (new tenant table): device (composite FK), who (`created_by_id`), when,
  file name, SHA-256, rows in the file, stored, already stored, skipped, first and last day. Forced
  RLS with the wrapped policy, `jantrik_app` SELECT only. Audited (`device_log_import`) by the API
  after the function. Export: INSTITUTE; kept for the institute's life (a few rows a month).
- **`device_punches.import_id`** (nullable, composite FK to the batch): which import stored the
  punch. NULL for received punches.
- **`attendance_devices.serial_no` nullable:** a device with no serial number is a "file import"
  device (no ADMS). The receiver looks devices up by serial number, so it can never reach one; no
  commands are queued for it, it has no OFFLINE alert and is not counted in the people's sync
  state. A serial number can be added later (it becomes an ADMS device).

## Routes (OWNER/ADMIN, module ATTENDANCE)

- `POST /attendance/device-imports/preview?deviceId=&…mapping` (multipart `file`): nothing is
  stored. The format (ZKTeco `attlog.dat` or a table), the detected or given column mapping, each
  row's group (`NEW` with the person, `UNKNOWN_ID`, `DUPLICATE_STORED`, `DUPLICATE_FILE`,
  `FUTURE`, `OUTSIDE_WINDOW`, `INVALID`), totals and up to 5 sample rows per group.
- `POST /attendance/device-imports?deviceId=&…mapping` (the same file): the same reading, then the
  function stores the `NEW` rows in one batch; the institute's punch processing is queued after
  commit. A second upload of the same file stores nothing (all `DUPLICATE_STORED`).
- `GET /attendance/device-imports`: the latest 50 batches.

## Processing

Imported punches go through the normal `process-punches` job. Differences, by `import_id`:

- never an entry or exit SMS, never an absent SMS for a past day;
- staff days rebuilt within the last 30 days (not 7); a MANUAL day is never changed;
- students (DAILY mode with auto-mark on): today as for received punches; a past working day's
  DEVICE register is updated (DEVICE records only), and a past working day with no register gets
  a DEVICE register unless more than half of the section's active students have no arrival. A
  register taken by a person, and any MANUAL record, are never changed.

## Screen

`/attendance/devices/import` (from the devices page): pick the device, choose the file, preview
(totals per group, samples, a column-mapping step when the columns are not certain), confirm, and
the list of past imports. The device form gets "No ADMS (file import only)".

## Tests

- DB: the function takes the institute from the context only; another institute's device and an
  inactive one are refused; `jantrik_app` still cannot INSERT punches or write batches; dedupe;
  the batch link; the window; schema-safety lists updated.
- Shared parser: `attlog.dat`, CSV, Excel cells, bad rows, Bangla digits, date orders, mapping
  detection.
- API e2e: preview groups, confirm idempotent, registers and staff days made, roles, module
  gating, another institute's device 404, the file-import device.
- Web unit tests for the preview helpers; one Playwright spec (CI only): upload, preview, confirm.
