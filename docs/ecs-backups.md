# ECS database backups

`nicokara-backup.timer` runs `server/backup.mjs` daily. Credentials and the AES-256-GCM key remain on ECS. `status.json` records the last backup whose remote content was verified; failed attempts do not advance it.

The PostgreSQL custom-format dump is written to a private temporary file, encrypted as NKA1, and authenticated/decrypted locally before upload. The plaintext temporary file is removed even on failure. Export has a 10-minute deadline and does not buffer stdout.

Remote backups use `database/atlas-<timestamp>.dump.enc.part-00000` etc. Each part is at most 16 MiB (or the bucket limit if lower), has a SHA-256 checksum, and is uploaded with up to three attempts. Every part is downloaded and checked. The concatenated remote bytes must match the complete local encrypted file hash. Only then is `database/atlas-<timestamp>.dump.enc.manifest.json` uploaded and read back. The manifest lists parts in order, their sizes and checksums, and the complete encrypted file size and checksum. The private bucket policy is preserved.

To recover a multipart backup, download the manifest and its listed parts using privileged storage credentials on a trusted host. Verify each part's size and SHA-256, concatenate them **in manifest order**, and verify the resulting size and SHA-256 against the manifest. This produces the original NKA1 encrypted file, compatible with `decryptBackup` in `server/backup.mjs`. Decrypt with the existing 32-byte backup key. The plaintext is a PostgreSQL custom-format archive; inspect with `pg_restore --list` and restore into a separate test database first. Never restore over production without separate authorization. Legacy single-object `.dump.enc` backups use the same encryption format.

After successful verification, retention keeps the newest 30 complete remote backups and their parts, using a fully paginated listing, and the newest 30 local encrypted dumps. Incomplete attempts are not counted as complete backups or automatically deleted. Inspect these separately if storage grows. Temporary export files and credentials must never enter Git.

## Incident on 2026-10-17

The last previously verified remote backup completed at 2026-10-07 15:23:21 Asia/Shanghai (17,667,869 bytes). Starting October 8, dumps exceeded the bucket's 52,428,800-byte object limit; October 17's local dump was about 165 MiB. The old single-object upload repeatedly timed out at 120 seconds. October 10 also hit the 256 MiB stdout buffer limit. Multipart upload and disk-based export remove both size constraints without raising the bucket limit or making it public.

Run a manual verification with `systemctl start --no-block nicokara-backup.service`, follow `journalctl -u nicokara-backup.service`, and check the service result and `/var/lib/nicokara-atlas/backups/status.json`. `verified:true` means remote bytes, the manifest, and local authenticated decryption passed. It does not claim that a database restore was performed.