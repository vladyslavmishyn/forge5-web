# PostgreSQL backup and restore

## Run the local recovery drill

From the repository root, run:

```sh
bash scripts/backup-restore-drill.sh
```

The script initializes a disposable PostgreSQL cluster under the system temporary
directory, applies the current initial migration, inserts synthetic registration
and team data, then checks those fields after a database server restart and after
a `pg_dump`/`pg_restore` into a freshly created database. It stops and removes the
temporary cluster on exit. It does not read `DATABASE_URL`, connect to a running
application database, or use real participant data. PostgreSQL client and server
utilities (`initdb`, `pg_ctl`, `psql`, `pg_dump`, `pg_restore`) must be installed.
If port 55439 is occupied, set `FORGE5_DRILL_PORT` to an unused local port.

## Production backup handling

Take backups from a machine with authorized access to the managed database. Keep
the dump in encrypted storage with access limited to the operators who need it;
registration data contains personal information. For example, use a protected
environment file or secret manager to supply the connection string, then:

```sh
pg_dump --format=custom --no-owner --file=forge5-$(date +%F).dump "$DATABASE_URL"
```

Keep the original dump unchanged until a restore has been verified. Restore into
a new, empty database first, never over the live database during a drill:

```sh
createdb forge5_restore_check
pg_restore --no-owner --exit-on-error --dbname=forge5_restore_check forge5-YYYY-MM-DD.dump
```

Verify schema and application data before considering the backup usable. At a
minimum compare row counts and review sample registration/team associations in
`users` and `projects`, plus `schema_migrations`. Protect the restore environment
to the same standard as production. After verification, remove the temporary
database and follow the organization’s retention policy for the dump. A successful
local drill checks the documented recovery path and PostgreSQL toolchain; it does
not validate credentials, network access, or managed-provider backup settings.
