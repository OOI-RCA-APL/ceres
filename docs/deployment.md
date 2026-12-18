# Deployment

This guide covers deploying Ceres as a production service on Linux or macOS.

## Overview

A typical production Ceres deployment runs on a physical Linux server with:

- A `ceres.yaml` defining component drivers that connect to instruments over TCP.
- A PostgreSQL (or SQLite) database for persistence.
- A SystemD user service keeping the engine running across reboots.
- An HTTP server providing the web console and REST API.

## Prerequisites

On the deployment server, you need:

- Python 3.14+
- [uv](https://docs.astral.sh/uv/getting-started/installation/)
- PostgreSQL (if using PostgreSQL instead of SQLite)

## Project Setup

Create a project directory, initialize it, and install Ceres.

```sh
mkdir /opt/my-project && cd /opt/my-project
uv init
uv add ceres-engine
```

Create your `ceres.yaml`. A production configuration typically looks like this:

```yaml
service:
  name: my-project

server:
  http:
    port: 8080
  authentication:
    secret: <generate-a-random-secret>
    duration: 30m

database:
  type: sqlite
  path: ./local/database.sqlite

logging:
  output: info
  store: debug
  events: true


components:
  - name: sensor-a
    class: my_project.SensorDriver
    arguments:
      host: 192.0.2.10
      port: 2101
      output: ./local/data/sensor-a/
  - name: sensor-b
    class: my_project.SensorDriver
    arguments:
      host: 192.0.2.11
      port: 2101
      output: ./local/data/sensor-b/
```

Paths are relative to the configuration file. A writable database creates the
directories leading to its file, so `./local/database.sqlite` works on a fresh project.
Other paths, like a driver's output directory, are the driver's own to create.

### Environment Files

Every `ceres` command reads a `.env` file from the project directory into its
environment before doing anything else, and the engine and its components inherit the
result. Variables already set in the real environment win over the file. The background
service runs from the project directory, so the file applies there the same way.

Use it for values your drivers read from the environment, and keep it out of version
control when it carries credentials.

### The `.ceres` Directory

Ceres keeps state that belongs to one machine in a `.ceres` directory next to
`ceres.yaml`: the address the running engine's CLI server listens on, the HTTPS
certificate and key that `ceres generate certificate` writes, and the
[write backlog](#write-backlog) while the database refuses writes. The directory carries
its own `.gitignore`, so nothing in it reaches version control. Leave it out of copies of
the project to other machines too.

## Validating Configuration

Before starting the service, validate your configuration.

```sh
ceres check
```

## Database Migrations

The `rust/ceres-database/migrations/` directory is the source of truth for the database schema. Every schema change ships as a migration file named `<id>-<name>.sql`, or `<id>-<name>.sqlite.sql` / `<id>-<name>.postgres.sql` when the SQL differs by backend, rather than as a standalone schema definition.

Whether the engine migrates on its own depends on whether the database is empty, not on which backend it is. An empty database has every migration applied at startup, on SQLite and PostgreSQL alike. A database with data in it is only checked, never migrated, so an upgrade that ships a migration is a deliberate step.

```sh
ceres database migrate
```

This lists the pending migrations and asks before applying them.

Show every known migration alongside its applied or pending status.

```sh
ceres database migrations
```

On startup a non-empty database has to already match what the running version of Ceres expects, and the engine refuses to start otherwise. Pending migrations mean you need `ceres database migrate`. A migration ID the running version does not recognize means the database was migrated by a newer version of Ceres than the one you are starting, which is what a downgrade looks like.

## Starting the Service

### Using `ceres service`

The simplest approach is to use the built-in service management.

```sh
ceres service start
```

This generates a service definition, installs it, and starts the service.

The service is named `ceres-<hash>`, where the hash is derived from the project directory, so several projects on one machine never collide. Set `service.name` in `ceres.yaml` to choose the name yourself.

**Linux:** a SystemD user service at `~/.config/systemd/user/ceres-<hash>.service`. `loginctl enable-linger` runs automatically, so the service survives logout.

**macOS:** a LaunchD agent at `~/Library/LaunchAgents/ceres-<hash>.plist`.

`ceres service status` prints the name and the exact path, which is quicker than working out the hash.

```sh
ceres service status
```

Stop and remove the service.

```sh
ceres service stop
```

### Reviewing the Service File

To inspect or customize the generated service file before installing it:

```sh
ceres service generate               # Print to stdout.
ceres service generate ./my.service  # Write to file.
```

## Managing Components

Once the service is running, manage components from any terminal.

```sh
ceres status                 # Show engine and component states.
ceres up all                 # Enable and start all components.
ceres down sensor-a          # Disable and stop a specific component.
ceres enable sensor-b        # Auto-start on next engine restart.
```

## Applying Configuration Changes

After editing `ceres.yaml`, preview what a reload would change, then apply it without restarting the service.

```sh
ceres reload --dry-run  # List the changes a reload would make.
ceres reload            # Make them and list what changed.
```

The engine compares the file with the running configuration and changes only what differs:

- Components added, changed or removed in the file are created, recreated or removed, along with any component referencing a recreated one. Unchanged components keep running.
- A changed `database` section reconnects the database, stopping every component while it does.
- A changed `server` section restarts the server, dropping every open connection, the console's included.
- Other settings apply in place.

`ceres reload` prints the changes as a table and exits with a nonzero status when a component fails to start or the database or server fails to come back, naming the failure. In the web console, "Reload Configuration" in the "Admin" menu shows the same preview and applies it. It refuses a reload when `ceres.yaml` changed after the preview and shows the new preview instead.

## Monitoring

### Web Console

With a `server.https` listener the web console is available at `https://<host>:<port>`, and with only a `server.http` listener at `http://<host>:<port>`. It provides a dashboard for monitoring component state, viewing logs, messages, alerts, and controlling components.

```sh
ceres console open    # Open in browser.
ceres console url     # Print the URL.
```

#### Dashboards

The console opens on "Home", which shows a dashboard. A dashboard is an ordinary workspace: a user who manages the engine picks "Set As Global Dashboard" from a workspace tab's menu to give it to every user, and any user picks "Set As Personal Dashboard" to add one for themselves. With several, Home shows a switcher and reopens on the one viewed last. Visitors who are not signed in see the first global dashboard that is also marked "Show On Workspaces Page". Without a dashboard, Home lists the user's pinned and recent workspaces.

"Workspaces" is the workspace browser. Each tab has its own address, `/workspaces/<id>`, which serves as its link, and a new tab lists every workspace the user can see.

#### The First Account

With `server.authentication` set and no users yet, the console's login page shows "Create Account" instead of signing in. The first account is an administrator unless its "Administrator" switch is turned off. Once any user exists, the page goes back to signing in and the server refuses to create another account this way.

A browser on the engine's own machine creates the account directly. A browser anywhere else needs the engine's setup code, which `ceres console url` and `ceres console open` add to the link they give while no user exists:

```sh
$ ceres console url
http://localhost:8080/login?setup=7KQ2-M9XD
```

The engine makes a new code each time it starts and keeps it out of its logs. A request that arrives through a proxy counts as remote, since the proxy itself connects from the same machine. Without `server.authentication` there are no accounts and nothing to set up. To recover a lost password, set a new one from the project directory, which the CLI stores hashed like any other:

```sh
ceres users update --where 'username eq alice' --set '{password: <new-password>}'
```

#### Inviting Users

An administrator adds a user without choosing their password by inviting them. "Invite User" on the "Users" page asks for a username, an email address and whether the user administers the engine, then shows a link to send them. The link opens "Create Account" with the username filled in, and choosing a password there signs the user in. From the project directory of a running engine, the CLI prints the same link:

```sh
$ ceres users invite ada --email ada@example.com
http://localhost:8080/login?invite=<token>
```

A link works once and for 7 days. Until it is used, the user cannot sign in at all, and the "Users" page marks them "Invited" or "Invite Expired". "New Invite Link" on the user's page, or `ceres users invite` with an existing username, replaces the link, and the old one stops working. The engine stores only a SHA-256 hash of each link's token, in the `user_invites` table that `ceres user-invites` manages like any other table, and deleting the user deletes their invite. With mail configured, inviting a user with an email address also mails them the link.

#### Mail

The engine mails invite and password reset links through the mail server `email` names. Links in mail point at `console.url`, the address people reach the console at, because the engine cannot trust the address a request claims. `email` requires it. A Postfix relay on the engine's own machine takes mail on port 25 without signing in:

```yaml
console:
  url: https://ceres.example.com

email:
  host: localhost
  port: 25
  security: none
  sender: Ceres <ceres@example.com>
```

A mail server elsewhere usually wants TLS and a sign-in:

```yaml
email:
  host: smtp.example.com
  port: 587               # 465 for `tls`, 587 for `starttls` and 25 for `none` when omitted
  security: starttls      # tls, starttls or none
  username: ceres
  password: <password>
  sender: Ceres <ceres@example.com>
```

The engine verifies the mail server's certificate against the operating system's trust store, so an internal authority the machine trusts works. `ceres check` connects and signs in to prove the settings. The engine starts without that check so a mail outage cannot keep it down. A mail the server refuses is logged as a warning.

#### Password Resets

With mail configured, the login page offers "Forgot Password?", which takes a username or an email address and mails that account a link that sets a new password. The answer is the same whether or not an account matches, and an account gets at most one such mail every 5 minutes. A disabled user and a user who has not accepted their invite get none.

An administrator issues a reset for any user with "New Reset Link" on the user's page, which shows the link and mails it when it can, or from the project directory of a running engine:

```sh
$ ceres users reset ada
http://localhost:8080/login?reset=<token>
```

A reset link works once and for an hour, and the user's current password keeps working until the link is used. The engine stores only a SHA-256 hash of each token, in the `user_password_resets` table that `ceres user-password-resets` manages.

Setting a password by any route, a reset, "Change Password", `ceres users update` or `load`, signs out every other session of that account. A session token carries a fingerprint of the password it was issued under and stops working once that password changes, and "Change Password" answers the session that made the change with a fresh token.

### Engine Resources

The engine measures its own process, the machine, the disks holding the project, the SQLite database file and each engine mount, and the database every 5 seconds. When the database is a PostgreSQL server on the same machine, the measurement includes that server's processes, and on PostgreSQL it lists each table's size with the planner's row estimate. The SQLite family reports no per-table sizes, since measuring them reads the whole file. The last hour of measurements stays in memory. Once a minute the engine stores that minute's average and maximum in the `engine_metrics` table, and it deletes stored rows older than a day. `engine.metrics` sets all three intervals:

```yaml
engine:
  metrics:
    every: 5s
    stored-every: 1m
    keep: 24h
```

The console's "Engine" page, under "Admin", charts CPU and memory for the engine, the database server and the machine, shows each disk's use and the database's size, and charts how many messages, particles, alerts and log entries arrived per hour, day or month. A component's page charts its own records the same way under "Records". `ceres engine` prints the same state and `ceres engine metrics` the history, one row per stored minute and then the newest measurement of each minute since, both with `-f json` for the API's own answer:

```text
Resources
╭─────────────────┬──────┬──────────────────────╮
│ Resource        │ CPU  │ Memory               │
├─────────────────┼──────┼──────────────────────┤
│ Engine          │ 0.3% │ 111.3 MiB            │
│ Database Server │ 0.1% │ 241.9 MiB            │
│ System          │ 3.1% │ 18.2 GiB of 36.0 GiB │
╰─────────────────┴──────┴──────────────────────╯
```

CPU is a share of the machine's whole capacity, every core counted. Each record table's `count` command takes `--every hour`, `day` or `month` to count per calendar bucket in UTC, log entries per level:

```sh
ceres logs count --every day --after 2026-11-01
```

A count per bucket that filters by nothing but `after`, `before` and `address` reads the `record_counts` table, where triggers on every record table keep a count per table, address, log level and UTC hour. It answers in milliseconds however many records the range holds, and any other filter counts the records themselves. The migration that adds the table fills it from every stored record once, taking time in proportion to the stored history.

Each measurement also counts, per component, the bytes, messages and reconnects of each connection with the time of its last message, and the runs, failures and durations of each routine, job and procedure call. A routine counts a run each time its body returns or raises, and a job counts one when its retries end. The stored minutes keep these counts with the engine's own. A component's page totals them in its "Details" under "Metrics" for the last hour or day, and `GET /api/components/{address}/metrics` answers them to anyone with access to the component.

### Files

The console's "Files" page browses, previews, downloads, and changes the files a deployment keeps. It lists every mount a component declares with `Mount.Field` (see [Mounts](components.md#mounts)), and anyone who may view the component may browse its mounts. The component's page links each of its mounts, and a "Files" widget puts one mount in a workspace, each browser keeping its own open directory.

A field set to `None` offers nothing. A temporary mount is listed with a "Temporary" badge, since its files go when the component releases it.

`server.files.mounts` serves directories that belong to no component, each under a name, as a path or a mapping of `path`, `access`, `layout`, and `zone`. A relative path resolves against the project directory, and a `layout` gives the mount dated folders and a "Today" button, as on a component mount (see [Layouts](components.md#layouts)). Every signed-in user may browse these mounts, up to their `access`, so none is served until configured. Serving the project directory read-only is a common choice:

```yaml
server:
  files:
    mounts:
      project: {path: ., access: view}
      logs: ./logs
```

The console hides entries whose names start with a dot until "Show Hidden" is on, which is a convenience and never access control, since the engine lists them like any other. `server.files.exclude` is the only thing that keeps an entry out of reach, since the engine never lists or serves a match in any mount. A pattern without a `/` matches a name at any depth, and one with a `/` matches a path from the mount's root. A listing reads every entry of a directory and stats up to 10000 of them, which is quick on a local disk and one round trip per entry on a network share.

```yaml
server:
  files:
    exclude: [.venv, node_modules, /data/raw]
```

A folder, or several entries picked together, downloads as one zip that the engine writes as it sends, stored without compression. The zip keeps dot names only while "Show Hidden" is on, and it leaves out excluded entries, special files, and symbolic links to folders or out of the mount. A file that cannot be read partway through ends the download in an error, so a cut archive never passes for a whole one.

Anyone who may operate a component may also upload, create directories, rename, move, copy, and delete in its mounts, while one who may only view it browses and downloads. A mount's own `access`, from its field or from `ceres.yaml`, lowers that for everyone, and `server.files.access` caps every mount, those in `server.files.mounts` included: `edit` (the default), `view`, or `none`, which hides every mount. An upload writes a hidden part file beside its target and renames it into place once complete, so no reader sees half a file, and the first listing an hour after a dropped upload removes its part. A copy writes its part the same way, a folder with everything in it but its symbolic links, and one request holds open until a large folder finishes copying. A folder copy the engine stops partway leaves its hidden part folder, which "Show Hidden" shows and Delete removes. The console keeps an existing file unless you confirm the replace, and deleting a directory asks you to type its name. A replace puts a new file at the path, so a component that holds the old one open keeps writing to the old file, and its writes never reach the new one. Writes act on a symbolic link itself and never follow one at the target. A link swapped in for a directory above the target during a request can still redirect that write, which takes someone already able to write inside the mount. `server.files.max_upload` caps the size of one upload. An entry's "Info" shows its full path on the server unless `server.files.reveal_paths` is `false`. "Copy", which puts a file's contents on the clipboard, works only on a console served over HTTPS, while "Copy Link" and "Copy System Path" work over plain HTTP too.

```yaml
server:
  files:
    access: view
    max_upload: 2GiB
    reveal_paths: false
```

### HTTPS

With a `server.https` listener the console is served over TLS, and browsers negotiate HTTP/2, which multiplexes every console request over one connection. Over plain HTTP browsers cap a page at about six connections per host, and each live video widget holds one, so a dashboard with several videos stalls. HTTPS lifts that limit.

The simplest HTTPS setup lets Ceres manage the certificate:

```yaml
server:
  https:
    certificate: auto
  http:
    redirect: true
```

Startup then creates a certificate authority in the project's `.ceres/tls` directory, once, and issues the HTTPS certificate with it. The certificate names localhost, the loopback addresses, the machine's hostname, and every address of its network interfaces other than loopback and link-local ones, with an ECDSA P-256 key, valid for 365 days. Ceres checks it at startup and daily while running, and issues a new one when it has less than 30 days left, or less than a third of its lifetime for one valid under 90 days, when it lacks a name, or when another authority signed it. The new certificate replaces the old one in the running listener, with no restart and without dropping open connections.

Browsers trust the certificate once they trust the authority, `.ceres/tls/ca.crt`. Every listener serves it at `/ca.crt`, the redirecting one included, and the console's login page links to a page with the download, its fingerprint, and steps for each operating system. The authority stays the same through every renewal, so each client trusts it once. It is valid for 10 years and Ceres never renews it. From 30 days before it expires, startup, the daily check, `ceres check`, and `ceres generate certificate` warn that it needs replacing.

Name the addresses and DNS names clients reach the server by under `auto`, in place of the detected ones, along with the lifetime and an authority of your own. A supplied authority has to exist, Ceres never creates one at a path the configuration names. Its certificate has to be a certificate authority allowed to sign certificates, and its key has to belong to it.

```yaml
server:
  https:
    certificate:
      auto:
        ip: [192.0.2.10]
        dns: [sensors.example.org]
        days: 365
        ca:
          path: /etc/ceres/ca.crt
          key: /etc/ceres/ca.key
```

`days` is at most 825, the longest Apple devices accept. Run the same issuance by hand with `ceres generate certificate`, which prints the authority to trust, the names, the expiry, and the fingerprint. It only writes when a certificate is due, `--force` reissues it, and `--ip`, `--dns`, and `--days` add names and set the lifetime.

```sh
ceres generate certificate
```

```text
Created the certificate authority .ceres/tls/ca.crt.
Wrote the certificate to .ceres/tls/server.crt.
Wrote the key to .ceres/tls/server.key.
Names: localhost, 127.0.0.1, ::1, sensor-host, 192.0.2.5
Expires: 2027-10-05
SHA-256 fingerprint: F7:65:82:76:E8:92:6A:D7:2B:21:F2:63:DD:72:1A:52:AC:E7:B3:12:A7:B4:FC:49:81:F9:2D:6B:13:2B:08:D0
Trust the certificate authority .ceres/tls/ca.crt on each client to trust the certificate.
```

Set `server.http.redirect` to keep the old `http://` bookmarks working after a move to HTTPS. The `server.http` listener then answers every request with a temporary redirect to the same path and query on the HTTPS listener, except `/ca.crt`, which it serves in place. Its port defaults to 80, and is typically the port the server served plain HTTP on before.

To serve a certificate from elsewhere, like one a public certificate authority issued, leave `auto` out and name its files with `path` and `key`, plus `key-password` for an encrypted key. Ceres then only reads them. Relative paths resolve against the project directory, and both default to `.ceres/tls/server.crt` and `.ceres/tls/server.key`.

```yaml
server:
  https:
    certificate:
      path: /etc/ceres/server.crt
      key: /etc/ceres/server.key
```

Without `auto`, `ceres generate certificate` writes the configured paths once, signed by the authority at `.ceres/tls/ca.crt`, and replaces them only with `--force`. The certificate is valid for 365 days unless `--days` sets another lifetime.

`ceres check` and engine startup fail when the certificate or key cannot be loaded, and name `ceres generate certificate` and `certificate: auto` when either file is missing. Without `auto`, both also warn once fewer than 30 days remain before the certificate expires, `ceres check` on its output and startup in the engine log. With `auto`, `ceres check` reports what startup is about to issue, without writing anything.

### Live Video Over WebRTC

With `server.webrtc` set, the console plays live video over WebRTC, which keeps it a fraction of a second behind its source, and falls back to HTTP when it cannot. The media passes through one UDP port, 8189 unless `server.webrtc.port` names another, so open that port to the browsers as well as the web listeners.

```yaml
server:
  webrtc: {}
```

Each session sends the video as the source produces it, frame by frame. When the socket's send buffer fills, the engine holds the packets back and sends them once it drains, so the host needs no tuning. WebRTC keeps within about a second of live: on a connection slower than the source's bitrate, it drops to the next keyframe rather than falling behind, while the HTTP stream buffers instead. A session logs one line when it closes, with the packets it sent, the packets the browser lost, and its requests to resend them, which tells a lossy network from a busy host.

### CLI Queries

Stream logs, alerts, or messages in real-time from the command line.

```sh
ceres logs follow                           # Stream all log entries.
ceres logs follow --where 'level >= warning'  # Stream warnings and worse.
ceres alerts follow                         # Stream alerts.
ceres messages select --field data --output messages.csv  # Export messages.
```

### REST API

The HTTP API provides programmatic access to the same data. Generate the OpenAPI schema for reference.

```sh
ceres generate openapi --output openapi.yaml
```

A running server serves its own OpenAPI document at `http://<host>:<port>/api/openapi.json`, and `/api` redirects there. Point any OpenAPI client at it, or read [the HTTP API reference](reference/http-api.md).

## Upgrading Ceres

To upgrade to a new version:

```sh
cd /opt/my-project
uv add ceres-engine==<new-version>
ceres service stop
ceres service start
```

If there are database schema changes, run `ceres database migrate` after upgrading and before starting the service.

## Logging

### Stdout/Stderr Redirection

Configure log file paths in the `service` section.

```yaml
service:
  name: my-project
  stdout: ./local/stdout.log
  stderr: ./local/stderr.log
```

### Log Levels

The `logging` section controls what is printed and what is stored.

```yaml
logging:
  output: info       # Minimum level for stdout.
  store: debug       # Minimum level for database storage.
  events: true       # Log component lifecycle events.
```

Per-component overrides are available. See [Configuration](reference/configuration.md#logging).

## Database Maintenance

### Pruners

Configure automatic record cleanup in `ceres.yaml` to prevent unbounded database growth. A pruner
removes rows from the database only, so an [exporter](exporters.md) keeps the rows it already
wrote in its files.

```yaml
components:
  - name: sensor
    class: my_project.SensorDriver
    pruners:
      - name: clean-messages
        prunes: message
        schedule: "0 0 * * *"
        where:
          age: {gt: 30d}
      - name: clean-logs
        prunes: log-entry
        schedule: "0 0 * * *"
        where:
          age: {gt: 7d}
          level: {le: info}
```

`where` holds the conditions a record must meet to be deleted. A component pruner deletes only
its component's records unless the condition names an `address`.

### Engine Maintenance

Pruners, exporters and jobs for the whole engine go at the top of `ceres.yaml`, beside
`components`, so they keep running whichever components come and go. An engine pruner or exporter
covers every address unless its `where` names one. An engine exporter writes into a mount of
`server.files.mounts`, and a job names the `component` it calls and the procedure, a query or an
action, with `call`.

```yaml
server:
  files:
    mounts:
      logs: ./logs

pruners:
  - name: prune-chatter
    prunes: log-entry
    schedule: "30 * * * *"
    where:
      level: {le: info}
      age: {gt: 90d}

exporters:
  - name: warnings
    exports: log-entry
    format: jsonl
    mount: logs
    period: day
    where:
      level: {ge: warning}

jobs:
  - name: check-status
    component: sensor
    call: status
    schedule: 10m
```

A component's own jobs take the same keys, and their `component` defaults to the component itself.
`ceres reload` applies changes to every engine pruner, exporter and job without restarting a
component, and the Engine page lists the engine's jobs and exporters under "Maintenance".

### Write Backlog

While the database refuses writes, through a full disk, a lost connection or a restart, the
engine holds the records it could not write and keeps collecting new ones. It retries the oldest
held records first, waiting from 1 s up to 60 s between failed attempts, and writes them in
chunks once the database takes writes again. The first failure logs one error and the recovery
logs "The database is writable again".

```yaml
database:
  type: postgresql
  backlog:
    memory: 256MiB
    limit: 2GiB
```

Past `memory`, held records spill to files under `.ceres/backlog`, each deleted once its records
are written. Records still in memory at shutdown spill too, and the next run writes them first.
When the spill files cannot be written either, records stay in memory up to `limit`. Past it the
oldest records are dropped in this order, each kind exhausted before the next: debug and info log
entries, particles, warning and higher log entries, raw messages, alerts. Every drop logs as
critical. A spill line or file that cannot be read is skipped and logged, never retried.

While the backlog holds records or has lost any, `ceres status` shows a "Write Backlog" table
with the records held, their size in memory and in spill files, the records dropped by kind and
the spill lines and files skipped. Administrators read the same values from `GET /api/engine`.

Give `.ceres` room for the longest outage you expect to ride out. A record the database itself
rejects, rather than an outage, is retried like any other, so such a record holds back the
records behind it until it is fixed.

### Manual Cleanup

Clear all data (preserving schema) if needed.

```sh
ceres database clear
```

### Database Shell

Open an interactive shell for ad-hoc queries.

```sh
ceres database shell
```
