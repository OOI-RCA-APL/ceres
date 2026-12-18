# Changelog

All notable changes are recorded here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/), with an "Unreleased" section collecting
changes as they land. `make release` retitles that section to the version and date and
creates the GitHub release from it, so this file is the only place release notes are
written, and the release workflow refuses a version that has no entry here.

## [Unreleased]

**Breaking**

- The server requests cancellation of a procedure call when its client disconnects. Async
  procedures receive `CancelledError` at cancellation points. A call that ends through
  cancellation emits `ProcedureCancelledEvent`. Cancellation does not undo completed side
  effects or interrupt synchronous work. Clients must keep the connection open until the call
  returns to avoid requesting cancellation.
- Workspaces store each button as a widget of its own, and a "Controls" widget loads as a section
  laying its buttons out as flex. Charts and meters store data sources. A console older than this
  release drops the widgets of a flex page and the sources of a chart or meter when it saves the
  workspace, so reload consoles left open across the upgrade before editing.
- `POST /api/reload` takes `{dry_run, fingerprint}` and answers the changes it planned or made,
  with their failures, rather than the scrubbed configuration. A `fingerprint` other than the
  configuration file's current SHA-256 is refused with `reload-config-changed-error` (409).
- `ceres reload` exits with a nonzero status when a component, the database or the server fails
  to come back after the reload.
- `Node.flush`, and so `Engine.flush`, no longer raises when the database refuses the write. The
  engine holds the records in its write backlog and writes them once the database takes writes
  again.
- The engine's address is `@`, the top of the address tree, in place of `~`. Migration 14 rewrites
  stored records, variables and workspace placements, which on a large database takes a while.
  `@:all` selects the engine and every component, `@:descendants` every component, and `@:children`
  the top-level components. A selector starting with `~` is refused. A `component` permission
  grant cannot target `@`, which `all` already covers.
- Settings are user variables. The `settings` table becomes `user_variables` (migration 13), whose
  names are namespaced with `/`, and the console's open tabs move from `workspaces` to
  `console/workspaces/open`. `ceres.setting` is `ceres.user_variable` (`UserVariable`,
  `UserVariableManager` and the rest), `Engine.settings` and `Database.settings` are
  `user_variables`, `EntityType.SETTING` is `EntityType.USER_VARIABLE` (`user-variable`), and the
  CLI's `ceres settings` group is `ceres user-variables`. The unemitted `SettingAssignedEvent` is
  gone.
- `GET /api/settings/{id}/{name}` and `PUT /api/settings` are replaced by
  `/api/users/{id}/variables` and `/api/users/{id}/variables/{name}`, which only the user and
  administrators reach. A write names the revision it read and is refused with
  `user-variable-changed-error` (409) when another write came first.
- Pruners, exporters and sieves select records with `where:` conditions in place of `filter:`,
  which loading refuses. A pruner's `max-age: 30d` becomes `where: {age: {gt: 30d}}`. A
  dispatch's `alerts:` filter becomes `where:` and its own `limit:`, 1000 when omitted, and
  `@sieve` takes `where=` in place of `contains=`, `prefix=` and `suffix=`. An exporter's `where`
  cannot read `age` or take a duration in `after` or `before`.
- A job names the procedure it calls with `call:` in place of `action:`, which loading refuses, and
  may call a query as well as an action. `component:` names another component to call, resolved
  under the job's own when relative. `GET /api/components/{id}/jobs` answers `component` and
  `call` for each job in place of `action`.
- Records are filtered by `where` conditions on any field, data fields included, in place of the
  keys that spelled an operator. `type_prefix`, `connection_suffix`, `data_contains`,
  `min_level`, `timespan`, `max_age`, `after_hour` and the rest, and the `or` and `and` group keys,
  are refused, and the CLI's matching flags are gone. `type_prefix: read` becomes
  `type: {starts-with: read}`, `min_level: warning` becomes `level: {ge: warning}` and
  `max_age: 1h` becomes `age: {lt: 1h}`. The keys naming a field, `address`, `type`, `level`,
  `connection`, `direction` and `id`, keep their meaning, and `after` and `before` stay and take a
  duration counted back from now as well as a time. Order, limit, offset and subsampling are
  accepted only where a list is read.
- Python drops keyword filters: `.where(...)` takes conditions built from a record class's fields,
  such as `LogEntry.level >= Level.WARNING`, functions of the record class, or condition dicts,
  and keeps only the `after` and `before` keywords. Ordering and paging move to `.order_by(...)`,
  `.limit(...)` and `.offset(...)`, `where(cls=Reading)` becomes `.of(Reading)`, and a channel's
  per-item predicate moves from `.where(function)` to `.keep(function)`.
- A workspace's stored filters read as conditions. A filter matching the whole text of `data` or a
  time of day has no condition form and is dropped when the workspace loads.
- Setting a password by any route ends every other session of the account. A token carries a
  `pwd` claim, a fingerprint of the password it was issued under, and a token without one is
  refused, so every session signed in before the upgrade signs in again once.
- `POST /api/auth/change-password` answers the new identity with its token, as login does, in
  place of the user, and takes `cookie` to assign it. The token that made the request stops
  working.

**Engine**

- A `where` condition maps fields to criteria: a value, a list of values, or operators `eq`, `ne`,
  `lt`, `le`, `gt`, `ge`, `contains`, `starts-with`, `ends-with` and `exists`, each text operator
  with a case-insensitive `i` twin such as `icontains`. `and`, `or` and `not` nest freely. A
  particle's or alert's data field is written by its path, such as `data.depth` or
  `data.samples[0]`, and compares by JSON kind, and `age` is the time since `timestamp`. The same
  tree runs as SQL on SQLite, Turso and PostgreSQL and as the live matcher. The CLI takes
  repeatable `--where`, one `field operator value` or a YAML tree, and the HTTP API a repeated
  `where=`.
- Exporter `fields` reach into particle data by path, such as `temperature:data.celsius`.
- `ceres.yaml` takes `pruners:`, `exporters:` and `jobs:` at the top level for the whole engine,
  beside `components:`. They cover every address unless their `where` names one, an engine
  exporter writes into a mount of `server.files.mounts`, and `ceres reload` applies their changes
  in place. `Engine.pruners`, `Engine.exporters` and `Engine.jobs` hold them.
- A migration that fails partway on SQLite leaves none of its statements applied, so rerunning
  it starts clean. Each script runs in one transaction with foreign keys off across it, and a
  script leaving a reference to no row is refused.
- A connection's `reconnect-schedule` takes a bare duration or crontab, as documented, where it
  refused anything but a mapping.
- `Engine.reload` takes `dry_run` and `fingerprint` and returns a `ReloadPlan` listing each
  change to settings, the database, the server and every component, with any failure.
- `ceres` and `ceres.concurrency` export `CancelledError`, so a component can catch its own
  cancellation without importing `asyncio`.
- Logging in to a disabled account is refused with `not-permitted-error`, rather than issuing a
  token every later request refuses.
- A scheduled job, pruner or exporter run that starts late still runs, once, where it used to be
  skipped when over a second late. `grace` on the item, or `scheduling.grace` on the engine or a
  component and inherited by its children, sets how late a run may start.
- Records the database refuses wait in a write backlog rather than growing memory without limit.
  It retries the oldest records first with backoff, spills to `.ceres/backlog` past
  `database.backlog.memory` (256 MiB), writes what spilled after a restart, and past
  `database.backlog.limit` (2 GiB) drops the oldest debug and info log entries first and alerts
  last. `GET /api/engine` answers its size.
- The engine measures its own CPU and memory, the machine's, a local PostgreSQL server's, the
  disks it uses and the database's size every `engine.metrics.every` (5 s), keeps the last hour
  in memory, and stores each minute's average and maximum in the new `engine_metrics` table for
  `engine.metrics.keep` (24 h). On PostgreSQL it also measures each table. `GET /api/engine`
  answers the newest measurement with the Ceres version, the Python build as uv names it and the
  start time, and `GET /api/engine/metrics` the history, both to every signed-in user.
- Each record table's count route takes `every=hour|day|month` and answers counts per calendar
  bucket in UTC, log entries per level. Migration 12 adds the hourly `record_counts` table, which
  triggers on every record table keep exact per address, connection, level, direction and type,
  with message payload bytes. A count filtered by nothing but `after`, `before` and `address`
  reads it rather than scanning every record. Migration 12 fills it from the stored records.
- `GET /api/{messages,particles,alerts,logs}/aggregate` totals the records a standard filter
  selects, in one window or per `every` calendar bucket in UTC, split `by` level, direction, type
  or connection. Each total carries the count, a message total its payload bytes, and with
  `field` a particle total the count, sum, minimum and maximum of that data field's numbers. Whole
  hours come from the rollup and a cache the engine checks against each hour's changes, so a long
  window stays fast whatever the filter, and the partial hours at either edge are read exactly.
- The engine counts per component what each connection received (bytes, messages, reconnects,
  last message) and each routine, job and procedure call it ran (runs, failures, durations), and
  stores the counts with its own metrics. `GET /api/components/{address}/metrics` answers them to
  anyone with access to the component. A lost connection's event names its connection.
- `UserVariableManager.assign` writes a user variable only if it is still at the revision the
  writer read, every write moving the revision, and `UserVariableManager.revisions` reads
  variables by name or `/` prefix with their revisions.
- With `server.authentication` set and no users, the engine accepts one first account through
  `POST /api/auth/setup`, an administrator unless `admin` is false. A request from the engine's own
  machine needs no proof, one from elsewhere or through a proxy needs the setup code the engine
  makes at each start and writes to `.ceres/server.json`, never to its logs.
- An administrator invites a user through `POST /api/users/invite`, which creates them with a
  random password and answers with a single-use token valid for 7 days, or replaces an existing
  user's token through `POST /api/users/{id}/invite`. `POST /api/auth/invite/check` names the user a
  token belongs to, and `POST /api/auth/invite` sets their password and signs them in. Invites are
  the `UserInvite` entity, stored as a SHA-256 hash in the new `user_invites` table.
- `email:` names a mail server, and `console.url` the address people reach the console at, which
  links in mail point at and `email` requires. With mail configured, an invite mails its link and
  its answer says `mailed`. `ceres check` connects to the mail server, and the engine starts
  without that check.
- A user asks for a password reset by mail through `POST /api/auth/reset/request`, which takes a
  username or an email address, answers 202 at once whether or not an account matches, and mails
  an account at most once every 5 minutes. An administrator issues a reset through
  `POST /api/users/{id}/reset`, which answers the token and mails it when it can.
  `POST /api/auth/reset/check` names the user a token belongs to and `POST /api/auth/reset` sets
  the password and signs in, refusing a used or expired token with `reset-invalid-error` (410). A
  token works once and for an hour. Resets are the `UserPasswordReset` entity, stored as a SHA-256
  hash in the new `user_password_resets` table (migration 16).

**CLI**

- `ceres console url` and `ceres console open` add the setup code to their link while the engine
  has no users, so a browser on another machine can create the first account.
- `ceres users invite <username> --email <email>` creates a user and prints their invite link, and
  with an existing username prints a new link in place of the old one. `ceres user-invites` manages
  the stored invites like any other table.
- `ceres users reset <username>` issues a password reset and prints its link, and
  `ceres user-password-resets` manages the stored resets. `ceres console url` prints `console.url`
  when it is set.
- `ceres status` shows the write backlog while it holds records or has dropped any.
- `ceres reload` prints each change it made as a table and its failures, and `--dry-run` lists
  the changes a reload would make without making them.
- `ceres engine` shows the engine's Ceres and Python versions, resources, disks, database and write
  backlog, and `ceres engine metrics` their history, both with `-f json`.
- Each record table's `count` takes `--every hour|day|month` to count per calendar bucket.
- `load --on-conflict update` keeps a row that collides on a table whose columns are all key,
  such as group memberships, where it failed with `incomplete input`.

**Web Console**

- With no users yet, the login page shows "Create Account" with an "Administrator" switch, on by
  default. Away from the engine's machine it asks for the setup code, which a `?setup=` link fills
  in.
- "Invite User" on the "Users" page creates a user and shows their invite link, "New Invite Link"
  on a user's page replaces it, and the list marks users "Invited" or "Invite Expired". An invite
  link opens "Create Account" with the username filled in.
- With mail configured, the login page offers "Forgot Password?", and a reset link opens "Reset
  Password". "New Reset Link" on a user's page shows an administrator a reset link, and the invite
  and reset dialogs say when the link went out by mail. "Change Password" keeps the session that
  made the change signed in.
- Every filter in a record view, list widget or data source is a field, an operator and a value,
  for record fields and data fields alike. "Add Filter" lists the fields each particle type
  declares, grouped by type, with the operators and value inputs their type takes, and picking one
  adds the type's own filter. A particle view's "Data Columns" shows chosen data fields as columns.

- The Engine page lists the engine's jobs and exporters under "Maintenance", where an
  administrator rebuilds an exporter's files.
- Every choice field shows its values as words, `pan_left`, `pan-left` and `panLeft` all reading
  "Pan Left". A procedure argument whose schema lists `oneOf` members with a `const` and a `title`
  shows each title.
- Opening a workspace stores no draft of it. A row whose stored widths miss the full span is
  mended while the workspace loads, a flex layout keeps its widgets' widths, a procedures widget
  shows its first procedure until one is chosen, and the messages widget's command history
  cursor is no longer saved with the workspace.
- The drawer lists the workspaces pinned from a tab's menu ("Pin To Drawer") and the five shown
  last, each with its place, a lock when private and a dot when it holds uncommitted changes, and
  "All Workspaces" chooses from every one. A click opens the workspace on its own page.
- Open tabs, pinned and recent workspaces, "Confirm Private Commits" and the statistics
  "Duration" follow the user to every browser, and two windows changing them at once both keep
  their change.
- "Reload Configuration" previews the changes before applying them, then shows what changed and
  what failed. A file changed after the preview is refused and previewed again.
- A console tab left open across an engine upgrade shows "Ceres Updated" and asks to reload, and
  saves no workspace draft from then on. It checks when the page comes back into view and when its
  streams reconnect.
- The "Engine" page, open to every signed-in user, charts the engine's CPU and memory, shows its
  disks and database, and charts the records that arrived. "Reload Configuration" on it stays with
  administrators. A component's page charts its own records under
  "Records", and under "Metrics" totals what each connection received and each routine, job and
  procedure call ran. One span, from the last hour to the last year, covers every one of these
  statistics, and the console remembers it.
- A component's page shows its workspace, which scrolls on its own and keeps each tab's place.
  "Details" opens the component's status, data, controls, storage and setup beside it, so a source
  is dragged straight onto the workspace, and covers it on a narrow screen. With no workspace
  open, the details take the page. "Manage Workspaces" in the add menu orders and shares the
  component's workspaces.
- "Home" at `/` shows dashboards, one at a time with a switcher when there are several. A tab's
  menu offers "Set As Global Dashboard" to engine managers, which every user gets, and "Set As
  Personal Dashboard" to anyone, and "Remove From ..." undoes either. Home reopens on the
  dashboard viewed last. Signed out, it shows the first global dashboard marked "Show On
  Workspaces Page". With no dashboard it lists the user's pinned and recent workspaces. Migration
  17 adds the workspace's `global_dashboard` field.
- "Workspaces" at `/workspaces` is a workspace browser. Each tab has its own address
  `/workspaces/<id>`, so back and forward move between tabs and a tab's address is its link. A new
  tab lists every workspace, searchable and grouped as pinned, recent, global, by component and
  private. The drawer's "Workspaces" reopens the tab shown last. A new "Components" page, opened
  from the icon beside the drawer's component filter, reports how many components run, their
  connections and alerts, each component's status, and the latest alerts.
  The Engine page opens on its uptime, write backlog, fullest disk and database size. Its
  "Database" chart compares the kinds of record stored now or stacks them over time, by count or by
  estimated size from each table's average row, and its "Disks" chart shows each mount's use over
  time.
- "Preferences" sets the color mode to "System", "Light" or "Dark" under "Theme", and "Zoom" draws
  the whole console from 80% to 150% in that browser.
- The drawer carries the project's name and its own toggle, and each page's bar takes the place of
  the application bar, with the drawer toggle while the drawer is closed. The drawer slides open and
  closed. A footer shows the local and UTC time and a menu for the color mode.
- `console.label` shows as a chip at the right of the console's header, marking a deployment such
  as `staging` without changing its title.
- Every "Add Widget" opens one composer, titled with the workspace it adds to. "From Data" builds
  widgets from any component's connections, particle types and fields, or actions, and "By Type"
  offers the kinds the target layout holds. A widget built from data arrives configured. "Add
  Selected" builds from the rows picked out in a component's details.
- A new workspace row holding only procedures, buttons, sections or tab strips opens sized to
  its contents. Dragging a row's edge fixes its height, and double-clicking the edge or "Fit Row
  To Content" sizes it to its contents again. A chart or other filling widget in such a row keeps
  its opening height.
- A button is a widget. It is dragged, picked out, copied, grouped and deleted like any other,
  and pressing it still runs it. A section, tab or carousel slide set to "Arrange: Flex" lays its
  buttons out side by side at their own sizes, wrapping as needed. Creating buttons for several
  actions makes such a section. A dragged button moves under the pointer as itself while the
  buttons around it make room, and dropping it onto or beside another button groups the two in
  such a section, on the side it was dropped.
- Dragging from empty space in a workspace, a section's page included, draws a selection box that
  picks out every widget it touches, and a section only once it is wholly inside. Shift, Command
  or Control adds to the selection, which may span sections and hold a section with widgets inside
  it.
- A widget resizes from its own edges: its bottom edge sets its row's height and its side edges
  trade width with the widget across the gap. Resizing one of several selected widgets changes
  every one of them by the same amount.
- "Settings" on one of several selected widgets of one kind edits them all in one dialog, where a
  field they disagree on shows "Mixed" until a value is chosen for all of them. Buttons open the
  same settings dialog as every other widget.
- Chart and meter settings open with a live preview and share one data picker, with "Manual
  Entry" for fields a component does not declare, now with a connection for both.
- Charts, meters and the new "Table" widget read data sources: a particle field, a count of stored
  messages, particles, alerts or log entries selected by the same filters a list widget takes,
  message payload bytes or average size, the engine's CPU, memory, disks, database and table sizes,
  or what a component's connections received and its routines, jobs and procedures ran. The data
  picker offers all of them under one search, and a chart plots at most two units, one per axis.
  Particle fields declaring different units with `Unit()` take an axis each, named by the unit.
  A meter counts over a trailing window such as the last 30 days. A table lists each source's value
  now beside its average, minimum, maximum or total over a span, opens a row's history, and adds
  that history as a chart. Saved charts and meters read as sources unchanged.
- "Show As" turns a chart, a meter or a table into another, keeping the settings each view had,
  and the switch in a chart's or table's header previews the other view without saving it.
- "Add To Workspace" on each Engine page card asks for a workspace, opens it and adds the card as
  a chart or a table there, in the view the card shows. A component's "Metrics" and "Records"
  sections add theirs to the open workspace.
- A meter follows a change of its data at once, rather than only after a reload.
- Right-clicking a value in a record view, such as a type, level, address or data column, offers
  "Filter To This Value" and "Exclude This Value".
- The filter bar completes a condition typed out whole, such as `level >= warning`,
  `time after 2026-12-01` or `depth > 10` for a declared data field, reading any common spelling of
  an operator (`starts with`, `starts_with`, `starts-with`, `starts`). Typed without a value, it
  adds the condition with its value input focused.
- Toasts are compact cards at the bottom center of the page, beside the drawer.
- A chart, meter or table whose data takes over a moment to load says "Loading" until it arrives,
  and abandons the request once a newer one replaces it or the widget closes.
- The data picker lists a type whose records come in on several connections once per connection,
  by the connection's label, and its search matches every word across component, connection,
  type and field. A chart or meter built from such an entry reads that connection alone.
- A meter reading several connections, records naming none counting as one, shows "Choose
  Connection" with a button per named connection rather than whichever reported last. A viewer's
  choice holds for that view only.
- Chart lines and series list entries name a connection by its label. The series list's
  connection menu is gone, since the picker chooses the connection.
- A chart carries its range on itself. "Earlier" and "Later" page by the range's length, the
  range label opens presets from "Last 1 h" to "Last 30 d", a calendar and typed "Start" and
  "End" times, and "Live" pauses or follows new data. Dragging across the plot zooms to that
  span and a double click or "Reset Zoom" returns. The range is each viewer's own and never
  saved, and the chart's settings choose the range it opens with.
- A chart reloads only the latest range asked for, so paging quickly never shows an earlier
  page's records under a later range, and a fixed range fetches its window rather than the
  whole span up to now. A record both loaded and streamed draws once, and a live record from
  before the window is dropped rather than held on the axis.
- A chart group reading every connection draws records naming no connection, or a connection
  found after the chart opened, on lines of their own rather than dropping them.
- A meter shows the unit its field declares unless "Unit" sets another, colors its value past
  optional warning and error bounds, and dims once its newest record is older than "Stale
  After". Its value draws at 24 px unless "Font Size" sets another size, and "Fit To Meter"
  shrinks it to fit the meter.
- A chart or meter added to a workspace opens its settings with the data search focused, and an
  empty one offers "Choose Data".
- Chart tooltips escape series names and values.
- Procedure pages offer "Abort" during a call. Leaving the page also aborts the request.
- A procedure's "Execute" is disabled for a user whose access cannot invoke it.
- Schema form labels are tied to their fields, so a screen reader announces a field by its
  title.
- The login page says when an account is disabled.
- Choosing a group in a user's "Add to Group" adds the user to it.
- The add and remove buttons of group members, user groups and permissions carry labels, so a
  screen reader names them.

## [0.51.0] - 2026-11-06

**Breaking**

- `--field` and positional field specs put the output name first, `alias:field`, and split at the
  last colon. `--field id:first` becomes `--field first:id`. A bare field is unchanged.
- A repeated output name keeps its last field, and one field can fill several output columns.

**Engine**

- A component's `exporters` write its messages, particles, alerts, or log entries to files on one
  of its mounts, one file per `hour`, `day`, or `month`, or one for `all`, named by a `path`
  template in UTC. The formats are `csv`, `jsonl`, `netcdf`, `raw`, or a custom writer. An
  exporter writes records live and rewrites its files on a `schedule`. `fields` chooses, orders,
  and renames the columns with `alias:field` specs. A `csv` file has a header only with
  `header: true`.
- A custom writer subclasses `ExportWriter` or `ExportLineWriter`, which `ceres` exports with
  `ExportSchema` and the built-in writers. `atomic_write` replaces a mount's file only after its
  block succeeds.
- `POST /api/components/{address}/exporters/{name}/runs` rewrites the files a range touches from
  the database. `GET` on the same path returns the exporter's recent runs.
- `range_mode` defaults to `expand` and also accepts `exact` and `shrink`. `on_conflict` defaults
  to `overwrite`, which keeps an existing file when the selection is empty or partial or the file
  starts before the stored history. `skip` keeps existing files, `error` refuses them, and `purge`
  rewrites or removes them regardless. `dry_run` lists each file the run would write, keep, or
  remove.
- `POST /api/components/{address}/playbacks` parses stored messages again over a range and
  replaces the particles their sieves stored. `level: full` also emits each particle's
  `ParticleEvent`. With `export`, it also rewrites the exporters' files. A range reaching before
  the history of the playback's sieves starts where that history does.
- A playback's `dry_run` parses the messages with fresh sieves and reports particle counts, export
  plans, and up to 100 log entries, without storing particles or writing files.
- Export runs and playbacks emit events as they start, progress, and end.
- `Particle.convert` keeps the particle's `connection`.
- `Mount.place` returns the path `Mount.file` would, without creating its folder.
- A flush writes at most 1000 rows per statement, so SQLite no longer refuses a large flush for
  too many SQL variables.
- Ceres now depends on `numpy`, `h5py`, and `h5netcdf` for `netcdf` files.

**CLI**

- `ceres export` and `ceres playback` start a run or a playback in the running engine and show its
  progress until it ends. Both take `--dry-run`. `ceres export` takes `--on-conflict` and
  `--range-mode`, and `ceres playback --export` takes `--on-export-conflict` and
  `--export-range-mode`.
- Record loads such as `ceres messages load` take `--export`, `--on-export-conflict`, and
  `--export-range-mode`. A running engine exports the loaded range at once, otherwise the engine
  exports it when it next starts.
- A refusal from the engine prints its message instead of its JSON.

**Web Console**

- A component's page lists its exporters and their latest runs. "Rebuild" rewrites an exporter's
  files over a range, "Play Back" replays stored messages, and "Files" opens the folder of the
  current file.

## [0.50.0] - 2026-11-02

**Breaking**

- `Directory` is a deprecated name for `Mount` and warns with a `FutureWarning` when built. It
  keeps only the name, so its methods are the `pathlib.Path` names `Mount` mirrors:
  `directory.open("a.txt", "w")` becomes `(directory / "a.txt").open("w")`, `exists(path)` and
  `touch(path)` become `(directory / path).exists()` and `.touch()`, `subpath` and `subdir`
  become `/`, `subpaths` and `iter_subpaths` become `iterdir`, `subdirs` and `iter_subdirs`
  become `iterdir` filtered by `is_dir()`, `remove` becomes `unlink` or `rmtree`, `move`
  becomes `rename`, and `create()` becomes `mkdir()`. The constructor takes no `parent` or
  `temporary`, and only a missing path makes a temporary directory. `/` returns a `Mount`, whose
  `path` holds the `Path` it returned before, and refuses an absolute path or a `..` segment.
- A relative `Mount` or `Directory` path in `ceres.yaml` resolves against the directory holding
  the file, wherever the engine runs from. A deployment that relied on the working directory
  moves its paths or runs the engine from the project directory.
- A mount field's configuration is a path or a mapping of `path`, `access`, `layout`, `zone`,
  and `files`. A bare path keeps every other key the field declares.
- `Engine.project_directory` gives way to `Engine.project`, whose `directory` is the same
  directory as a `Mount`.
- `tzlocal` joins the dependencies, and `tzdata` on Windows, for the `local` time zone and IANA
  zone names.

**Engine**

- `Mount` holds a directory a component reads or writes. Its methods mirror `pathlib.Path`,
  joining with `/` never leaves the directory, and `parent` stops at it. `mount.aio()` returns an
  `AsyncMount` with the same methods as coroutines that run off the event loop, so a mount field
  is always typed `Mount`, sync code or async. `create` writes a new file whole or not at all,
  `append` adds to one, and `writable=False` makes the component's own writes raise
  `PermissionError`.
- `Mount.Field` declares a mount the console lists, with a `title`, a `name`, `writable`, and an
  `access` of `edit`, `view`, or `none` that bounds what the console may do with it.
  Configuration may lower `access` further, `output: {path: ./data, access: view}`, and never
  makes a read-only field writable. A field with no path holds a temporary directory, removed
  once nothing refers to it.
- A mount's `layout` keeps its files in dated folders, such as `{yyyy}/{MM}/{dd}`, in the time
  zone its `zone` names, `utc`, `local`, or an IANA name. `dated(when)` returns the folder
  holding `when`, creating it, and `periods(after, before)` walks the folders that exist for a
  span, oldest first. Configuration replaces either key, and `layout: null` turns the layout off.
- A mount's `files` name each kind of file a component writes into its dated folders, such as
  `{"still": "still_{HH}{mm}{ss}.jpg"}`, and `file(kind, when, values)` returns the path a new
  file takes, creating its folders. Configuration replaces any kind the field declares and no
  other.
- `PathTemplate` renders file names from Unicode LDML date symbols, such as `{yyyy}{MM}{dd}`,
  `{epoch}` in seconds, milliseconds, or microseconds, and the names of the component, mount,
  connection, project, and host, the same on every platform, and names the symbol meant for any
  other spelling. `PathTemplate.Field` makes one configurable and refuses a bad template when the
  class is created or the configuration loads, and `mount.render(template, when, values)`
  renders it in the mount's zone.
- `/api/files` lists the mounts a caller may view and, under each one, lists directories, serves
  and describes files, uploads, creates directories, renames, moves, copies, and deletes. A
  folder or a selection downloads as one zip the engine streams as it writes. Anyone who may
  view a component browses and downloads its mounts, and anyone who may operate it also changes
  them, up to the mount's `access`.
- `server.files` configures the file browser. `mounts` serves directories that belong to no
  component, none until configured, each a path or a mapping of `path`, `access`, `layout`, and
  `zone`. `exclude` keeps matching entries out of every mount, `max-upload` caps one upload,
  `access` caps every mount at `edit`, `view`, or `none`, and `reveal-paths: false` keeps an
  entry's location on the server out of the console.
- An upload or a copy writes a hidden part file beside its target and renames it into place once
  complete, so no reader sees half a file. The first listing an hour after a dropped upload
  removes its part.
- A component's description in `/api/components` carries the mounts the caller may view.
- `Project` names the project a configuration file belongs to, and `Engine.project` returns it.
- Response compression leaves `application/octet-stream` alone, since binary data of an unknown
  type is rarely compressible and often large.

**Web Console**

- The drawer's "Files" page lists the project's mounts and every component's mounts, with
  component addresses as folders, and its Back and Forward move through where you have been. A
  read-only mount shows a lock in the mount list and along the path, and a temporary one a
  "Temporary" badge.
- The file browser selects entries by click, keyboard, and "Select All", and acts on them from
  the toolbar and a context menu. It uploads dropped files, creates folders, renames in place,
  moves and copies through a folder picker, deletes after you type a folder's name, and
  downloads a file, a folder, or a selection. It asks before replacing a file.
- A file previews beside the listing as an image, video, audio, or highlighted text with a raw
  view. "Info" shows an entry's details and full path, and the listing's columns are yours to
  choose. "Copy Link" and "Copy System Path" work everywhere, and "Copy", which puts a file's
  contents on the clipboard, works over HTTPS.
- A "Files View" widget puts a mount in a workspace, each browser keeping its own open folder,
  and a component's page links each of its mounts.
- Preferences open as their own page, the drawer marks the page you are on, and its component
  rows stay dim until hovered or open.

## [0.49.3] - 2026-10-16

**Engine**

- WebRTC sends video at the source's rate instead of pacing it to a bandwidth estimate, which
  held a 10 Mbit/s source 20 s behind live at fewer frames per second than HTTP. A network
  narrower than the source now makes every session skip to its next keyframe once a second of
  video waits to leave, so the picture stays within a second plus one keyframe interval of live.
- Response compression leaves alone what a codec or an archive already compressed: video, audio,
  WOFF fonts, and zip, gzip, zstd, xz, bzip2, 7z and rar files. Another pass shrank none of them
  and spent the CPU a live video keeps busy. Text, JSON, uncompressed fonts and unknown binary
  data still compress, for the slow links ceres often runs behind.

**Web Console**

- A WebRTC video whose browser stops decoding it, as when Chrome falls back to its
  `NullVideoDecoder` after a hardware decoder fault, reconnects after ten seconds and logs the
  decoder it had. On Auto, two such stalls within a minute switch the widget to HTTP.
- Safari no longer reconnects a live HTTP video every few seconds. It read the stream's length
  from what it had buffered and ended playback at the newest frame, so the console now gives a
  stream that declares no length an endless duration.
- Workspace edits follow the user across tabs and browsers. A tab writes its draft only when it
  holds an edit of its own, so reloading one no longer puts its older copy over a draft written
  elsewhere, and a tab with no edit of its own takes the newer draft once it is back in view.
  Two tabs both holding edits still to write each write theirs, and the last one wins.
- The Transport setting reads Auto, WebRTC and HTTP, and the dialog says which one a video on
  Auto plays over, with the reason when it fell to HTTP.

## [0.49.2] - 2026-10-16

**Engine**

- WebRTC paces its media at the bandwidth it estimates the path to the browser has, rather than
  sending each keyframe at once, so a constrained path loses fewer packets and shows fewer
  freezes. A packet that finds the socket's send buffer full waits for it to drain rather than
  being dropped, and each session keeps 4096 sent packets to resend the ones the browser
  reports lost. A session logs a warning when its host's network falls so far behind that it
  drops a packet anyway, and one line on close with the packets it sent, the packets the
  browser lost, and its requests to resend them.
- The WebRTC server's log lines reach the engine log, at the levels `logging.output` and
  `logging.store` keep. They went nowhere before, so a session that failed, ended, or never
  connected left no trace.

## [0.49.1] - 2026-10-15

**Engine**

- Websockets open over HTTPS again. A browser on an HTTP/2 connection opens its sockets with
  an extended CONNECT, which every socket route answered 405, so the web console showed no
  statuses or live updates when served over HTTPS.

## [0.49.0] - 2026-10-15

**Breaking**

- The `server` section names its listeners. `server.bind` replaces `server.host`,
  `server.https` (`port`, `certificate`, `min-version`) replaces `server.ssl`,
  and `server.http` (`port`, `redirect`) serves plain HTTP. `server.host`, `server.port`, and
  `server.ssl` are rejected, so rewrite them before upgrading. `server.port: 8080` becomes
  `server.http.port: 8080`, or `server.https.port: 8080` beside a former `server.ssl`. Its
  `cert`, `key`, and `key-password` move under `certificate` as `path`, `key`, and
  `key-password`, its `version` gives way to `min-version`, `"1.2"` by default or `"1.3"`, and
  its `ca-certs` has no counterpart, so drop it.
- The engine no longer creates a `local/` directory in the project. A SQLite database still
  creates the directories leading to its file, and `ceres service` creates the directories of
  its log files.
- The CLI finds a running engine through `.ceres/server.json` in the project instead of a file
  under `/tmp`, so restart a running engine after upgrading.
- Serialized data objects name their fields as the YAML does, so API responses carry `class`
  rather than `cls` and an entity filter carries `or` and `and` rather than `or__` and `and__`.
  Both spellings are still read.

**Engine**

- A procedure's docstring is parsed, Google sections and Sphinx fields alike. Its arguments' text
  becomes their fields' descriptions in the arguments schema, the schema's description keeps only
  the prose, and procedures in the components listing carry `returns` and `raises`.
- The server offers HTTP/2 over a `server.https` listener. Browsers then multiplex every
  console request over one connection, which lifts the six-connection limit that stalled a
  dashboard with more than a few live video widgets.
- `server.http.redirect` turns the HTTP listener into one that temporarily redirects every
  request to the same path and query on the HTTPS listener, so `http://` bookmarks keep
  working after a move to HTTPS.
- An empty `server.https` section listens on port 443 with the certificate and key at
  `.ceres/tls/server.crt` and `.ceres/tls/server.key`. `ceres check` and startup fail when the
  certificate or key cannot be loaded, and name `ceres generate certificate` and
  `certificate: auto` when either file is missing.
- `server.https.certificate: auto` has Ceres issue and renew the HTTPS certificate itself,
  signed by a certificate authority it creates once in `.ceres/tls`, or by the one `auto.ca`
  names, which has to exist, be allowed to sign certificates, and fit its key. Startup and a
  daily check issue a new certificate when it has less than 30 days left, or less than a third
  of its lifetime for one valid under 90 days, lacks a configured or detected name, or another
  authority signed it, and the running listener presents it without a restart. From 30 days
  before the authority itself expires, they warn that it needs replacing, since Ceres never
  renews it. `auto` takes `ip`, `dns`, and `days`, 365
  by default and at most 825.
- Every listener serves a managed certificate's authority at `/ca.crt`, the redirecting one
  included, and the console's login page links to a page with the download, the authority's
  fingerprint, and steps for trusting it on each operating system.
- Ceres keeps machine-local state in a `.ceres` directory next to `ceres.yaml`, which carries
  its own `.gitignore`.
- `rtsp()` streams of one source share one connection to it when they use the same `copy`,
  `transport`, and `stall_timeout`, so a source allowing few sessions serves any number of
  viewers. A viewer joining starts from the latest keyframe, a viewer reading too slowly skips
  to the next keyframe and holds up no one else, and the connection stays open three
  seconds after its last viewer leaves so a reloaded page finds it open. A stream without
  `reconnect` ends on a lost source while the others reconnect.
- `rtsp()` streams report what happens to the source as events: `StreamLostEvent` once per
  outage, `StreamReconnectScheduledEvent` for its first reconnect attempt,
  `StreamReconnectedEvent` with the attempts and length of the outage, and `StreamEndedEvent`
  when the stream ends on its own. A stream returned from a procedure reports on that
  procedure's component. Code reading `rtsp()` itself passes `component=` to get them.
- Live video plays over WebRTC when the new `server.webrtc` section is present: `port` (UDP
  8189 at `server.bind`), `hosts` to advertise, `max-sessions` (32), and `no-ice-timeout`
  (10 s). A browser posts its offer to `/api/components/{id}/procedures/{name}/whep` for a
  procedure returning an `rtsp()` stream, and H.264 and H.265 are sent as the source sends them.
  Open the UDP port in the firewall, or every video plays over HTTP.
- WebRTC refuses a source whose frames arrive out of display order, as B-frames make them, with
  409 `reordered`, since a browser would play them back and forth. `?reordered=drop` drops the
  frames nothing references and sends the rest at a lower frame rate.
- Moving a workspace to another component, or to the engine root, needs view on the destination
  for a private workspace and manage for a shared one. Widget addresses relative to the old
  component are rewritten so they keep pointing at the same components.

**CLI**

- New `ceres generate certificate` issues the HTTPS certificate and key, an ECDSA P-256 pair
  signed by the certificate authority, naming localhost, the loopback addresses, the hostname,
  and the machine's interface addresses, or the `auto` names, plus any `--ip` and `--dns`
  names. Under `certificate: auto` it runs the issuance startup runs and only writes a
  certificate that is due, otherwise it refuses to replace existing files. `--force` replaces
  them either way and `--days` sets the lifetime, 365 days by default. It prints the authority
  to trust, the names, the expiry, and the SHA-256 fingerprint.
- `ceres check` and engine startup warn when an HTTPS certificate Ceres does not manage expires
  within 30 days. Under `certificate: auto`, `ceres check` reports what startup is about to
  issue, and warns when the certificate authority expires within 30 days.
- `ceres run --development-source` serves the engine over plain HTTP alone, leaving any
  `server.https` listener out, so the console dev server can proxy to it and a project
  without a certificate still runs.

**Web Console**

- Video widgets reconnect on their own when the stream drops, ends, stands still for ten
  seconds, or never answers, at once and then every five seconds. The last frame stays up
  meanwhile, with a small countdown in the corner. A new "Reconnect" setting, on by default,
  brings back the error box instead.
- Descriptions render as Markdown and are cut to three lines with a "Show more" when longer.
- A procedure's docstring is split into its prose, its arguments' text, shown under each
  argument's field, and what it returns and raises, shown beside the result. Google sections and
  Sphinx fields are both read.
- Control buttons can call queries as well as actions, under a "Procedure" field. A query's
  result shows under the arguments form when the button asks for arguments, or otherwise in a
  popup that can run the query again. A new query button runs without asking first. Queries
  returning a file or a stream are not offered.
- The workspaces section says "No workspaces yet." with a create button for each kind of
  workspace on one line when it is empty, and an empty group shrinks to one line naming what
  it lacks. Create buttons sit beside their group's label.
- A workspace's "Move" picks its location, the engine root or any component, and dragging a
  workspace onto a component in the sidebar moves it there.
- A "Section" widget groups widgets under a collapsible header, beside tabs and carousel.
- Live video plays over WebRTC where the server and browser allow, for the lowest latency, and
  otherwise over HTTP. A "Transport" setting picks "Automatic", "WebRTC", or "HTTP". The
  header names the transport, and clicking it cycles the setting. On "Automatic" the settings
  say why HTTP was chosen.
- Live video over HTTP stays within seconds of its source. It plays faster, up to 3x, when
  behind, and jumps forward when more than five seconds behind.
- Video widgets have their own controls: play, mute, a seek bar over the buffered video, a
  "Live" button that returns to the newest frame, and fullscreen. Space toggles play.
- A video in a codec the browser cannot decode says which codec and what to try.
- Cmd/Ctrl+S commits a workspace. A private workspace's commit can skip its confirmation, from
  the dialog or Preferences.
- A widget with no component set uses its workspace's component, shown as "(Default)", and
  follows the workspace when it moves.

**Fixes**

- Report every workspace commit. The console shows a toast while the commit runs, a success toast
  when it lands, and an error toast naming the cause when it fails. A commit or draft save the
  browser cannot send within 15 seconds, which happens when video widgets hold every connection
  the browser allows to the server, now fails with that message instead of hanging silently.
- Dismissing the "Commit Changes" dialog with Escape no longer commits.
- A procedure returning a stream or a file now reports how its call ended. A returned file
  completes the call. A returned stream ends it when it closes, with `ProcedureCompletedEvent`
  when it ran out, `ProcedureExceptionEvent` when reading it raised, and
  `ProcedureCancelledEvent` when it closed early, such as a client leaving a live video view.
  Before, such a call reported `ProcedureCalledEvent` and nothing after it.
- Pressing a locked control button no longer opens its arguments popup as well as running it.

## [0.48.1] - 2026-10-01

**Fixes**

- Keep top-level components in configured order after a reload. A recreated component used to
  move to the end, so the console listed it after the components left alone.

## [0.48.0] - 2026-10-01

**Breaking**

- `StreamingOutput.stream` is no longer public. Read an output's bytes through
  `async with output: async for chunk in output:`.
- `BaseOutput.to_response()` and `OutputResponse` are removed, and Ceres no longer depends on
  Starlette. Outputs are served by the Ceres server.
- `rtsp()` no longer takes `ffmpeg`, `tune`, `preset`, or `loglevel`, since it streams through
  the FFmpeg built into Ceres.

**Engine**

- Build FFmpeg 9.0.2 into Ceres and remux `rtsp()` streams in-process, so a host needs no
  `ffmpeg` on its `PATH`.
- Re-encode with `rtsp(copy=False)` to H.264 through OpenH264 2.6.0, for 8-bit 4:2:0 sources.
- Carry one MP4 stream across an `rtsp()` reconnect, ending it only when the codec, frame size,
  or codec parameters change.
- Tag H.265 from `rtsp()` as `hvc1`, which Safari requires to play it.

**Python API**

- `StreamingOutput` is an async context manager and an async iterable, so a procedure can read
  another's stream and its cleanup still runs (#174).
- `StreamingOutput` takes `http_filename`, sent as `Content-Disposition` like `FileOutput`.

**Web Console**

- Space the video widget's toggles in three even columns and the account page's in two.
- Draw a boolean field without the presence bar. An unset optional boolean shows a dashed,
  empty track, and an error outlines the switch in red.

**Packaging**

- Building from the sdist compiles the bundled FFmpeg and OpenH264, which needs a C and C++
  compiler, and an MSYS2 shell on Windows.

**Development**

- Add `ceres-rtsp-server`, a test RTSP server that serves a built-in H.264 or H.265 clip and
  drops, stalls, refuses, or restarts on cue.
- Run the release workflow with `dry_run` to build every wheel without publishing.

**Fixes**

- Close a streaming output's producer as soon as the client leaves, which was left to garbage
  collection.
- Stream `rtsp()` on hosts with FFmpeg older than 5, where `-timeout` opened a listening socket
  and no video played.

## [0.47.1] - 2026-09-29

**Fixes**

- Schedule a component's static pruner on Python 3.14, which failed with
  `NameError: name 'PrunerConfig' is not defined`.

**Packaging**

- Require `uuid-utils` 1.0 or later, whose `uuid7` takes only a keyword `nanoseconds`.

## [0.47.0] - 2026-08-21

**Web Console**

- Choose what shape each chart series is drawn in, so one chart can carry a line and a
  scatter together. An existing chart draws every series as a line until each one is set.
- Draw a workspace's icon on every tab, shared as well as private, and mark an edited
  workspace beside it.
- Show a tab's close button faintly at rest.

**Fixes**

- Redraw a chart series when its shape changes, which left the chart empty until it was
  reloaded.
- Reach zero from whichever side a chart's data leaves free when its axis is anchored there,
  so an all-negative series hangs from a zero at the top.
- Draw a record view's connection filter with an icon that reads as a link rather than as a
  power plug.
- Hold a color swatch round where the row it sits in runs out of room.

## [0.46.0] - 2026-08-21

**Engine**

- Record the connection a particle was parsed from, which a sieve bound to one connection
  fills in.
- Give a connection a `label` and a `description`, the description defaulting to the
  docstring of the component field holding it.
- Report the connections stamped on each particle type's records alongside its fields.
- Index each record table's address alongside its timestamp, and alongside the level,
  connection, or direction a record view filters with it, so a filtered listing seeks its rows
  instead of reading back through every newer one. Migration `0010` builds these, holding each
  table closed to writes while it does, which takes minutes on a large history.
- Answer a listing over a component's subtree as one ordered seek per branch, the branches read
  from the records so a decommissioned component's history is still reached.
- Compile SQLite 3.51.3 into the engine, from 3.46.0.

**Python API**

- Rename `Source.label` to `Source.uri`, which every source answers as a URI.
- Accept several connections on `@sieve`, given separately or as a sequence.

**Web Console**

- Show the connection a message or particle arrived on.
- Filter a chart series group to one connection, and draw a line per connection for a type
  several of them produce.
- Set how many decimal places a chart or meter reads a value to.
- Fit a chart's Y axis to the shown series or to all of them, with a separate toggle for
  anchoring at zero.
- Choose a connection for a meter.
- Build a messages or particles view from a component's connections, dragged into a workspace
  or created from their context menu.
- Build a particles view from a declared particle type the same way, selecting type headers
  with a held shift or command.
- Build a controls widget from a component's actions, one button per action.
- Peek a workspace into view when it is chosen from a list or from a docked tab strip.

**Fixes**

- Draw every console icon from the bundle rather than fetching any from a public service,
  which left a console on an isolated network showing none of them.
- Host the engine on the environment's own interpreter when running from a development
  source, rather than whichever one `PATH` offers.
- Dismiss an inline rename opened from a menu when the pointer goes elsewhere.
- Offer a record view's connection and address choices from the addresses its own filter
  reaches, rather than every one the engine carries.

## [0.45.2] - 2026-08-19

**Fixes**

- Reach a running engine directly over loopback, ignoring `http_proxy` and the
  resolver, so a proxied machine no longer reports it as stopped.

## [0.45.1] - 2026-08-19

**CLI**

- End the built-in help entries with terminal punctuation like every declared one.
- Skip rebuilding an unchanged development source, trimming delegated startup.

## [0.45.0] - 2026-08-19

**CLI**

- Serve every command natively, `run` and `check` spawning the engine host in the
  project's interpreter and everything else running in the binary alone.
- Move the migration runner and its SQL scripts into the native engine.
- Keep the console dev server and its ports running across watch-mode restarts.
- End every help line with terminal punctuation, style the banner as `Ceres: <version>`,
  and list the table command groups when `ceres` runs bare.
- Read a `.env` file from the project directory into the environment for every command.
- Run the whole stack from a source checkout with `--development-source`, which now builds
  the checkout's CLI, points the environment at an editable install of it, and delegates
  the command to its binary. The `CERES_DEVELOPMENT_SOURCE` environment variable provides
  a standing default the flag overrides, and `--no-development-source` or
  `CERES_NO_DEVELOPMENT_SOURCE` turns delegation off.
- Rename the update commands' `--assign` option to `--set`.
- Boolean options on create and update commands take an optional value, so `--admin false`
  works beside `--admin` and `--no-admin`.
- Add `--yes` to apply changes without a confirmation prompt, and fail cleanly when input
  ends at one.
- Watch mode with a development source also watches the checkout's Rust crates, rebuilding
  the extension before the restart.
- Suggest the `--option=--value` spelling when a flag-shaped token lands where an option
  expects a value.

**Web Console**

- Add Y axis fit modes to chart widgets, anchored at zero or hugging the data, and a
  toggle drawing the axis positive-down.

**Python API**

- Remove `ceres.main`, the CLI being native. `python -m ceres` still execs the binary.
- Entity and record models report their public `ceres.*` module paths, so pickling and
  introspection see the documented names.
- Model fields store values as passed, parsing YAML text only at the CLI, load, and HTTP
  query edges.

**Fixes**

- Store a quoted YAML scalar from the CLI as its string, parsing create and set text
  exactly once.
- Parse repeated YAML query parameters element by element, so a folded list filter
  matches.
- Create alerts without a payload with their declared empty default on the native path.

**Development**

- Generate the Python entity models from the Rust schemas in a `ceres-models` build
  script, checked in CI.
- Mark generated files with an `@generated` banner.

## [0.44.1] - 2026-08-17

**Fixes**

- Fix `ceres run` serving the web console and API on a random port instead of the
  configured one.

**Development**

- Serve a page explaining how to build the web console when a source checkout has no
  bundle, in place of an empty page.

## [0.44.0] - 2026-08-17

**Web Console**

- Rewrite the console on Nuxt, with a refreshed look in both color modes.
- Build record filters by typing in a filter bar. Field names offer their declared filters,
  free text matches record data, and conditions group with `and`/`or`, reorder by dragging,
  and copy between widgets showing the same kind of record.
- Open filters and a "Hide" entry from each record column's header menu, with hidden
  columns saved on the widget and a chip to restore them.
- Choose the displayed encoding of a message's data: text, hex, or binary.
- Keep record views pinned to arriving records until scrolled up, and scroll smoothly
  through history without the list shifting underneath.

**Development**

- Add `ceres run --development-source` in source checkouts, serving a console rebuilt as
  it is edited, with `--development-console-port` to serve it beside the built-in one.

## [0.43.0] - 2026-08-14

**CLI**

- Require and type-check create arguments in the parser, so a missing flag or a value
  outside its set is named exactly rather than refused vaguely.
- Name the field and reason when a create or load value fails validation.
- Prompt for `users create`'s password with echo off when `--password` is omitted, so
  passwords stay out of shell history.

## [0.42.1] - 2026-08-14

**CLI**

- Point `systemctl --user` at the user bus when the session lacks one, enable linger
  before anything needs that bus, and fail service commands loudly when the underlying
  `systemctl` or `launchctl` call fails.
- Resolve the runtime interpreter from the path the binary was invoked as, so a service
  spawned with a clean environment finds its own virtual environment.

## [0.42.0] - 2026-08-14

**Web Console**

- Build chart and meter widgets from a component's declared particle fields, selected in a
  searchable tree, dragged into a workspace, or created from the context menu.
- Rename value widgets to meters, migrating stored widgets on load.
- Derive a chart's Y axis unit from the plotted fields' declared units when its own unit
  setting is blank.
- Keep the workspace tab strip on screen at both edges of the page, with a toggle that
  shows and hides the workspace content.
- Drag workspaces between the "Shared" and "Private" groups with a copy-or-move choice,
  and edit visibility from "Workspace Settings" behind the same lost-access warning.
- Serve workspaces flagged "Show On Home" to anonymous visitors, redacted, and offer a
  "Log In" button on the signed-out home page.
- Unlock control widget arguments by default and show them in the confirm dialog.
- Offer widget rename on hover, and link procedures and meter widgets to their component
  from the widget context menu.

**API**

- Embed each component's declared particle types in the components listing.

**Engine**

- Derive the particle types a component emits, retrievable with their field schemas.
- Add a `Unit` field marker that publishes a measurement unit in a field's JSON schema.

## [0.41.2] - 2026-08-10

**Fixes**

- Create the directories leading to a configured database file, so a fresh project's
  first run works without preparing them.

**Documentation**

- Rewrite the comments and documentation for clarity, and correct stale claims in the
  development and driver guides.

## [0.41.1] - 2026-08-07

**Fixes**

- Fix engine commands failing to start when installed as `ceres-engine` from PyPI.

## [0.41.0] - 2026-08-07

**Engine**

- Rewrite the core in Rust. The engine, server, record path, and filter compiler are now
  native, while the authoring surface (components, entities, configuration, and the public
  `ceres` API) remains Python and is unchanged.
- Move the Turso database backend to the native core, removing the `pyturso` and
  `sqlalchemy` Python dependencies.

**Documentation**

- Revise the documentation throughout, with the configuration, CLI, HTTP API, and Python
  API references generated from the code.

**CLI**

- Rewrite the CLI in Rust. Most commands are instant now, where every command used to be
  noticeably slow to start. `python -m ceres` remains available everywhere.

**Packaging**

- Publish to PyPI as `ceres-engine`, with pre-built wheels for Linux (x86_64, aarch64),
  macOS (arm64, x86_64), and Windows (x64), for both the standard and free-threaded CPython
  builds.
- Release under the MIT license.

## [0.40.0] - 2026-05-05

- Add `size` parameter to `@packable` decorator for compile-time size assertions
- Add `order` parameter to `@packable` decorator to set `__byte_order__`
- Add `PackedSequence` schema for fixed-length homogeneous binary sequences
- Add docstrings, test suites, and coverage tooling
- Remove `Failure` wrapper, make `Error` inherit from `Exception`
- Revamp docs, replace examples, fix sieve connection filtering

## [0.38.0] - 2026-04-15

**Breaking**
- Rename `Message.content` to `Message.data` to align with particles.
- Rename `_internal` module to `__internal__`.
- Restructure `ceres.data` into a package, split `util` module into various submodules.
- Require Python 3.14+.

**Features**
- Split `ceres/data.py` into a `ceres/data/` package with a new `binary` module providing `PackingSchema`, `PackedTuple`, `PackedModel`, `pack`/`unpack` helpers for struct-style binary serialization.
- Refactor how particles are defined, add `BinaryRegexParticle`.
- Make `DataObject` handle generics like `BaseModel`.
- Add built-in `ceres.concurrency.sleep` function.
- Add `@sieve` decorator to declare sieves as methods, refactor connections into distinct managed objects (#134).

**Fixes**
- Fix parameterless `@sieve`.
- Fix `ConnectionConfig` requiring a `class`, now defaults to `Connection`.
- Fix byte order resolution in `ceres.data.binary` packers.

**Web Console**
- Add pause button to chart widget.
- Replace `TextContent`/`SpecialCharacter` with `DataContent`/`DataToken` in record view.

## [0.37.0] - 2025-10-17

**Web Console**

- Add a new "Button" widget to workspaces, which can be configured to call a component's action with pre-set arguments. The button's color, style and tooltip can all be customized. Closes #117.
- Fix issue where clicking the clear button on a schema form input would not immediately clear the visual text.
- Fix issue where component address inputs in workspaces wouldn't show the current value.

## [0.36.0] - 2025-10-09

**Engine**

- **BREAKING** — Fix database insert of messages containing null bytes. 
  
  *To upgrade you should drop the `ix_messages__content` index in the database, then either restart Ceres or run `ceres database init` to reconstruct the index. Failing to do so will cause slow message searches.*

**API**

- Don't log useless ASGI errors when web socket authentication fails. 

**Web Console**

- Fix wonky dotted border of component status badges when running in Safari.

## [0.35.2] - 2025-09-16

**Web Console**

- Update to `echarts@5.6.0`, removing old, inefficient workaround for appending data while zooming. 
- Make the x-axis of workspace charts scroll linearly with time.
- Update `quasar`, `vue` and related packages to their latest versions, perform required project structure changes.
- Update most other packages to their latest versions, addressing all issues `npm audit` found.
- Run type-checking in `link` task and CI, fix discovered linting issues.

## [0.35.1] - 2025-09-15

**Web Console**

- The last widget in workspace rows will now always grow to the end properly.
- Workspace widget rows can now be split equally into 3 or 5 widgets. This is implemented utilizing 120 subdivisions of space for each row, rather than the previous 100.
- Fix issue where "Working Copy" would sometimes not disappear after committing changes to a workspace.
- Fix drop zone between workspace widgets being too far to the left.

## [0.35.0] - 2025-09-15

**Engine**

- Add `StreamingOutput` and `FileOutput` return types for component queries, allowing them to return a mime-typed data stream or file data from a path, rather than only being able to return JSON serializable objects.
- Add `rtsp` helper to proxy an RTSP URL as a `StreamingOutput` object which can be returned from a query. This requires `ffmpeg` to be installed for the current user in order to re-stream the input RTSP stream as MP4.
- Rename `ceres.stream.Stream` and related classes to `ceres.channel.Channel` instead. This helps separate the concept from byte streams, which are the more commonly encountered meaning in Python. It's also the more commonly used name for the same concept in other languages like `Rust` or `Go`.

**REST API**
- Add API endpoints for calling and retrieving info of component queries and actions specifically, in addition to the generic `procedures` endpoints which already existed.

**Web Console**
- Add `WorkspaceWidgetVideo` to workspaces, allowing users to select any query returning a video-typed `StreamingOutput` or `FileOutput` object to render. In Safari, streaming video uses the `MediaSource` API to stream the video directly into a media buffer, who's URL is then passed to the `video` element as `src`. The reason why is Safari's `video` element doesn't support chunked video responses being sent directly back from an HTTP endpoint, and instead requires the endpoint to support range requests, which doesn't really make sense when streaming live video. This was a pain to figure out, but it works.
- Use a centrally located widget type registry to manage configuration and related components, rather than hard coding a bunch of conditional rendering for each widget type.
- Change schema form inputs to all have obvious clear buttons if the value is allowed to be removed.
- Add "+" button to create a schema form array when the current array value is undefined. A clear button takes its place after being clicked, this effectively works as a toggle.
- Clicking the blue/grey sidebar indicator for schema form inputs no longer toggles (creating initial value or setting undefined) the current value.
- Indicate errors in schema forms using the colored side indicator. If there is an error, the indicator will appear red, and hovering over it will show a tooltip showing what the error is.
- Overall, improve the look and feel of schema forms.
- Only list components with procedures in procedures view widget.

**Development**
- Add `./scripts/host-rtsp.sh` to spin up a looping RTSP stream for testing in development.

## [0.34.1] - 2025-08-06

**General**

- Fix streamed entity queries not freeing memory until completed.

**CLI**

- Fix `--version` flag command being ignored.

## [0.34.0] - 2025-08-05

**General**

- Implement `min_level` and `max_level` filters for logs and alerts.

**Web Console**

- Make it more obvious that record view headers are clickable and can be used to edit filters.

## [0.33.1] - 2025-08-04

**CLI**

- Fix issue with using websocket endpoints from CLI.

## [0.33.0] - 2025-08-01

**Console**

- Reintroduce the ability to export and import workspaces to/from file.
- Make the background of dark mode workspace widgets a bit darker for better contrast.

**CLI**

Fix issue where passing JSON data to some CLI commands would fail.

## [0.32.0] - 2025-07-29

Long time coming with this one. This was originally intended to just be a base implementation of workspaces, but ended up being a much larger update.

Primary Changes

- Implement shared workspaces. 
    - Workspaces are now stored in the database, and can be shared with other users.
    - Doing so has required adding three new tables to the database: `workspaces`, `workspace_memberships` and `workspace_edits`.
    - Users have associated workspace memberships which specify a "workspace role," which can be either `viewer`, `editor`, or `manager`.
        - `viewer`: Can change workspace content (widgets) for themselves, but cannot commit the changes to the shared version.
        - `editor`: Can change workspace content AND commit those changes to the shared version of the workspace.
        - `manager`: Can change and commit workspace content AND settings, including the workspace's name, members, and general permissions. Managers can change the workspace role of any member, can remove members or delete the workspace altogether.
    - Workspaces can specify general access permissions for user roles `viewer`, `operator` or `admin` to allow users with roles meeting the given _user role_ to see and join the workspace as a given _workspace role_.
    - Any user can create workspaces at any time. Creating a new workspace defaults to only allowing access to the current user, IE, it will be private.

Other Changes

- Web Console
    - Many UI elements now look more consistent by using global styles.
    - Added icons to most buttons/menu items.
    - Show leading `@` for components that are direct children of the root component in the sidebar.
    - Show leading `.` for components that are children of the above.
    - Sidebar component control menu (the one with actions like "Stop" / "Start," etc.) now hides unnecessary actions when said action would do nothing, indicates how many components would be affected by multi-component actions and has colored icons to make things more readable and prevent mistakes.
    - Many other small design tweaks.
    - Workspace widgets now snap their sizes to ~10px increments. This allows users to easily make widgets the same size without fiddling too much, and prevents floating point weirdness in workspace data to cause the UI to show the workspace as modified when it really hasn't been.
    - Add "value" widget to display a single value from the latest particle matching a query.
    - Fix infinite looping API calls in record view which were triggered under certain conditions.

- Engine / API
    - Entity filters now include "and" and "or" fields to allow more complex queries.
    - Fix bug where eager tasks and 

- CLI
    - Added `database shell` command to open `sqlite3` or `psql` on the current database.
    - Remove `database dump` and `database load` commands. These are now handled by the dedicated entity `load` and `select` commands.

## [0.31.0] - 2025-05-22

- Show affected components when running start, stop, enable, disable, up and down commands on CLI.

## [0.30.0] - 2025-05-22

- Implement `TCPServer` and `UNIXSocketServer`.
- Implement `UNIXSocketConnection`.
- Refactor and revise connections, use events instead of logging.
- Use `anyio` for all built-in server and connection implementations.
- Fix unrelated error where pruning deletes weren't executing properly.
- Generate kebab-case aliases for `DataObject` and `ValidatedDataclass`.

## [0.29.1] - 2025-05-21

- Ensure connections disconnect when EOF is received over the stream.
- For connections, delay by initial reconnect scheduler delay after disconnecting before doing a reconnect.
- Explicitly yield to the event loop during connection processing.

## [0.29.0] - 2025-05-16

- Add `Event.level` with default values for all built-in events.
- Make logging configuration better and more flexible, adding minimum levels to log for events and alerts and minimum levels to output to stderr and save to the database.
- Keep workspace chart tooltips in web console contained within chart bounds, preventing them from being partially obscured by the canvas edges.

## [0.28.1] - 2025-05-14

- Fix missing `timespan` default for workspace chart query in web console.

## [0.28.0] - 2025-05-14

- Implement time-bucketing based subsampling for records, but most importantly, particles, and use it for rendering workspace charts. 

  Record filters now support the following subsampling options:

  - `subsample_every`: Subsample results by selecting at most one record per this interval of time.
  - `subsample`: Subsample results by selecting at most one record per `subsample` divisions of the total time range specified by the filter.
  - `subsample_select`: Specify which record to choose per subsampled time bucket specified by `subsample_every` and `subsample`. If unspecified or `None`, this will default to `SubsampleSelect.FIRST`.

## [0.27.2] - 2025-05-12

- Remove usage of `AbstractEventLoop.add_signal_handler`, which can't be used on Windows.

## [0.27.1] - 2025-05-09

- Remove `launchd` package dependency. It's not necessary, is unmaintained, as was causing very strange errors to be thrown when using `ceres service` commands.

## [0.27.0] - 2025-05-08

- Implement CLI `load` command for all entity types. Entities can be loaded into the database from either JSON/JSONL files or CSV.
- Add `--output` option to CLI data commands.
- Allow specifying fields as position arguments for `select` and `follow` in the CLI.

## [0.26.2] - 2025-05-08

- Fix `cancelling` `wait_any` not cancelling after the call itself is cancelled.
- Handle `ceres run --watch` in a more robust way.
- Fix slow `EmailStr` validation for users.

## [0.26.1] - 2025-04-14

- Fix possible exception in `Address.parent`.
- Correctly rename "Code" to "Type" and "Info" to "Data" in dispatcher emails.

## [0.26.0] - 2025-04-07

- Allow specifying `--data-format json` to output newline delimited JSON, and `--data-format csv` to output CSV data, when running the `select`, `create`, `update`, and `delete` CLI commands. This option defaults to the `json` format (JSONL).

## [0.25.0] - 2025-04-03

- Add CLI `follow` commands to live-print new messages, particles, alerts and logs. For example, to see the latest messages being received/sent, run `ceres messages follow`.

## [0.24.4] - 2025-04-03

- Fix component subscriptions exiting immediately, causing component UI elements to appear to never load in console.

## [0.24.3] - 2025-04-02

- Only access Pydantic's `BaseModel.model_fields` on class instances to avoid deprecation warnings.

## [0.24.2] - 2025-04-02

- Fix issue where having extra cookies while accessing the API over HTTP/2 could cause authentication to fail. See https://github.com/encode/starlette/discussions/2916.

## [0.24.1] - 2025-04-01

- Fix change password dialog in web console.

## [0.24.0] - 2025-03-20

- Drop `hypercorn` in favor of `granian`, a webserver written in Rust that's currently the fastest available ASGI server. Additionally, it's actively maintained and getting better, and faster, over time. Once Granian supports utilizing multiple threads and we're able to support free-threaded Python, this should give us another pretty nice performance boost. https://github.com/emmett-framework/granian
- Use a random port instead of a Unix socket for CLI operations that communicate with the server over HTTP. This is done because Granian doesn't support Unix sockets yet. See https://github.com/emmett-framework/granian/issues/97.
- Fix issue where server websocket endpoints were not actually being closed upon request from the client and only closing the browser tab would successfully kill running websocket endpoints.

## [0.23.0] - 2025-02-14

- Allow `enable`, `disable` and `status` commands when server is offline.
- Don't enable ancestor components on `enable`.
- Fix how enabled components are started by the engine.
- Add `/api/alive` endpoint to check if the server is running.
- Add `VariableFilter.value`.

## [0.22.5] - 2025-02-13

- Fix user create page.

## [0.22.4] - 2025-02-13

- Fix workspace charts not fully rerendering after changing between light and dark mode.
- Fix error when "Timespan" in workspace chart is empty.
- Fix blank users page.

## [0.22.3] - 2025-02-12

- Yield to the event loop while running iterated queries in entity managers. This prevents blocking the main thread when retrieving large numbers of database entities at once.
- Fix issue in web console where updating configuration on component UI displays would sometimes work incorrectly.

## [0.22.2] - 2025-02-11

- Allow `MessageFilterArgs.address` to be a `str`.

## [0.22.1] - 2025-02-11

- Fix `--version` flag in CLI.

## [0.22.0] - 2025-02-11

- Refactor, improve and test entity managers and filters.
- Rename `log_entries` table to `logs`.
- Add `log` and `alert` as synonyms for `log` and `alerts` in `Node`.
- Autogenerate simple entity API routes.
- Use `defer_build=True` via the `DeferBuild` mixin on most in-library instances of `DataObject` to improve startup performance.
- Move manager classes into the same module as their related objects.
- Refactor manager classes, use consistent base classes and protocols.
- Move classes in `ceres.role` to just be under `ceres`.
- Cascade user deletes and updates to settings.
- Fix issue where imported workspaces would sometimes immediately disappear.
- Allow creating components with name as first positional argument.

## [0.21.2] - 2025-01-23

- Fix `container` retrieval in `_execute_component_actions`.

## [0.21.1] - 2025-01-23

- Fix `users create` command using `--data.` prefix for user fields.

## [0.21.0] - 2025-01-22

- Expose `cancel`, `concurrently`, `wait_any`, and `wait_all` in `ceres.util`.

## [0.20.0] - 2025-01-21

* Switch to `pydantic-settings` for CLI instead of `typer`.
* Fix issue with websockets preventing server shutdown.

## [0.19.0] - 2025-01-14

- Refactor `parent` and `engine` logic for components to only allow one "container" node for each. This node is available at `ComponentSystem.container`.
- Allow `ComponentSystem.detach()` to detach a component from its container, whether that's another component or an engine.
- Attach components to containing engine/component during initial creation to avoid missing initial log messages. This is done through the new `__with_container__` parameter on components.
- Add `Engine.attach` method.
- Remove `graceful_timeout` from HTTP server, which was causing shutdown to delay 3 seconds when websockets were open.
- Fix issue with reload not detecting changes in some component configuration fields.
- Add `__slots__` to `ComponentSystem` and `Engine`.

## [0.18.0] - 2025-01-13

- Implement "pruners": recurring jobs that delete records from the database on a schedule.
    
    ```yaml
    pruners:
      - name: log-pruner
        prunes: log-entry
        schedule: 5s
        filter:
          min_age: 30d
    ```

## [0.17.0] - 2025-01-07

- Fix dependency specifiers to actually use the latest compatible versions of libraries.
- Use `asyncio.eager_task_factory` in created event loop by default.
- Expose `ensure_event_loop` in `ceres.util`.
- Add `uvloop` and `eager` options to `ensure_event_loop` which both default to `True`.

## [0.16.1] - 2025-01-04

- Optimize SQL queries generated by entity filters.

## [0.16.0] - 2025-01-03

- Fix component cancellation issues caused by usage of `asyncio.gather` which does not wait for cancelled tasks when the containing coroutine is cancelled. A `concurrently` helper method has been added which does essentially the same thing as gather, but runs tasks in a `TaskGroup` to handle cancellation properly.
- Don't make SQLAlchemy entity classes Pydantic dataclasses. An update to Pydantic has caused this to stop working.
- Allow `StreamReader` to be used across different threads/event loops. This is necessary for logging to work properly from camera control scripts, which run in a separate thread.
- Use consistent plural naming of entities in REST and CLI APIs. Rename `/log-entries` router/subcommand to just `/logs`.
- Refactor how loggers are handled. Add `get_logger` function, allow converting `Level` to and from Python's log level integers.
- Allow query and action methods to be non-async. Technically, this was already possible, but type checking did not accept it.

## [0.15.1] - 2024-11-22

- Use `uv` as package manager instead of Python.
- Improve performance of appending to workspace record views.
- Slightly reduce console bundle size by using `lodash-es` rather than `lodash`.
- Remove unintended `venv` and `venvPath` from `pyright` configuration in `pyproject.toml`.

## [0.15.0] - 2024-11-21

- Add "particle" and "sieve" systems.
- Rename `Alert.code` to `Alert.type` and `Alert.info` to `Alert.data`.
- Remove unused `search` and `search_fields` from filters.
- Add `timespan`, `after_hour`, `before_hour`, `after_minute`, and `before_minute` filter fields to record filters.
- Rename disconnect and reconnect settings for `Connection` to `disconnect_on` and `reconnect_on`.
- Allow passing cron or timedelta expressions as schedules in configuration.
- Allow specifying query arguments in database configuration.
- Use `JSON` instead of `JSONB` in database to preserve key order, use mapped columns rather than strings where possible.
- Add filter fields for searching JSON columns as text.
- Add GET routes for single record types in API.
- Add configurable zstd, brotli and gzip compression to web server.
- Allow configuring web server CORS settings.
- Add "Chart" widget to workspaces.
- Compile web console to single JS and CSS files for better caching in low bandwidth scenarios.
- Add syntax highlighting to code-like fields in web console.
- Add request batching to web console to improve performance.
- Various other bug fixes and small improvements all-around.

## [0.14.0] - 2024-10-07

- 991b692 Add "workspaces" to web console.

## [0.13.3] - 2024-06-19

- 55cc38e Make `count` command faster for common cases

## [0.13.2] - 2024-06-18

- a945d95 Don't use BRIN index with Postgres due to Hydra incompatibility

## [0.13.1] - 2024-06-18

- fea0686 Fix console parsing of `Config` model on reload

## [0.13.0] - 2024-06-18

- 3b70f25 Add `BaseEntityManager.select`, use `model_construct` for better performance
- a6abf8a Move `tool.ruff.lint.ignore` to its own `pyproject.toml` section
- 3c2dcf0 Use constant `TypeAdapter(Any)` for `jsonify` and `simplify`
- 6de5d1c Add full `write` args to `write_json`, add `color` argument
- 6c923ea Remove `black`, use `ruff format`
- 6b4223f Fix variable `address` not being searchable
- 6b11473 Make `order` field nullable for CLI
- 01631c9 Remove duplicate `order` field from `VariableFilter`
- c408141 Make `Database` importable from `ceres.database`
- 65fa6e8 Type check `order` and `search_field` arguments, move base classes under `_internal`
- 1a2c785 Allow arbitrary entity ordering
- fc01cd3 Make `use_database()` a context manager
- 6249949 Allow using `Database` as context manager
- 21703d4 Replace `BaseRecordFilter.within` with `max_age` and add `min_age` field, remove `StatisticsFilter.within`
- 642dd63 Disallow extra arguments to `BaseFilter`
- 79e3012 Fix record ordering
- 26da0d1 Check that configured `dashboard` components exist
- 18d548b Make address objects pickleable
- 9939c3a Remove `id` from `Variable`
- b6729da Fix missing `VariableFilter` `address` field
- 4737982 Change item `order` values to `oldest` and `newest`
- fa914a3 Add `variable` CLI router, refactor CLI code, don't print engine logs unnecessarily
- 06bf833 Add `Variable` entity type, remove `Store`
- 0d58d18 Use non-greedy wildcard for default line-separated `Connection` regex pattern
- ac875e9 Make `Address` and its superclasses not inherit from `str`
- 27aab00 Remove `extras = ["all"]` from `typer` dependency

## [0.12.0] - 2024-06-13

- Fix missing `StoreRow.id` default value on insert. This caused enable/disable to not work if the `stores` table was using the new schema.
- Use trigram indexes for text-searched database columns when using Postgres.
- Use gin indexes for timestamp columns when using Postgres. 
- Use `ClassVar` for entity `__tablename__` and `__abstract__` in entity row classes so `pyright` doesn't think they're required arguments.

## [0.11.0] - 2024-06-11

- Fix `enable` and `disable`.

## [0.10.0] - 2024-06-11

- Fix dependency specifications.
- Improve CLI startup speed for some commands.
- Refactor and fix issues with `Engine.reload()`.
- Allow creating a `Component` (and all subcomponents) from a `ComponentConfig` using `ComponentConfig.create()`.
- Validate `ComponentConfig` `class` and `arguments` automatically.
- Refactor config related objects.

## [0.9.0] - 2024-06-06

**Major Changes**

*Breaking*

- Require Python 3.12 or higher.

- All ceres-related functionality of components is now available on `Component.system` rather than being directly on the components themselves. This has been done primarily to avoid naming conflicts between user-defined attributes and methods and ceres-defined ones. For example, in a component, the original `self.name` is now available at `self.system.name`, and any component which wants to define its own `name` field for configuration can do so.

- Events, messages, alerts, log entries and statistics for components and the engine are manageable using manager instances. For instance, to emit an event from a component, call `self.system.events.emit(Event, **kwargs)`, and to query messages, call `await self.system.messages.get_all(limit=50)`. Entity managers are also available on `Database`.

- Component jobs are now managed from `Component.system.jobs`.

- The `@on` decorator has been renamed to `@listener`.

- `Connection` now supports the following `arguments`:
  - `regex`:  A `bytes` regex pattern which will be used to extract messages from a data buffer. Upon finding a match, all data in the buffer before the end of the match is dropped.
  - `regex_flags`: `RegexFlags` used for compiling `regex`. Defaults to `"MS"` (MULTILINE | DOTALL).
  -  `buffering` settings:
    - `read`: How many bytes to read from the incoming stream and into the buffer at a time. Defaults to 1 KB.
    - `limit`: The maximum number of bytes to keep appending to the buffer before dropping `drop` bytes from the beginning. Defaults to 100 KB.
    - `drop`: The number of bytes to drop from the beginning of the buffer when the buffer grows larger than `limit`. If multiple drops are necessary to bring the buffer down to `limit` bytes, the minimum *multiple* of `drop` bytes will be dropped from the beginning of the buffer.

*Internal*

- References and events should work more consistently now.
- Many types and methods are now imported lazily to cut down on import times. This is done through the use of the `ceres._internal.lazy.lazy_imports` context manager.
- Use `from __future__ import annotations` whenever possible to reduce import times and avoid imports for type hinting. This is especially handy due to the lazy importing of types.

## [0.8.0] - 2024-03-06

- Change `ceres.ui.Value` to `ceres.ui.Text`.
- Add `css_style` and `css_class` fields to all `Element` types.
- Add `ceres.ui.HTMLElement` to `Element` types to render raw HTML.
- Allow rendering multiple dashboard components by passing a list of addresses to `console.dashboard`.
- Add `azip_latest` to `ceres.internal.utilities` until we can figure out a better way to handle its use case.

Fixes

- Fix some typing issues on latest Pyright.
- Fix issue with `DatabaseFilter.matches` not matching certain some strings to `search`.

## [0.7.0] - 2024-02-28

- Implement users and authentication.
- Implement coarse permissions levels, including admin, operator and viewer.
- Add additional CRUD commands and endpoints for both API and CLI, including the ability to create, retrieve, update and delete users.
- Overhaul error handling using `Failure` exception type.
- Support HTTP-2 and HTTP-3.
- Fix issue where left sidebar could be downsized enough to disappear entirely.

## [0.6.3] - 2024-01-19

- Fix `eat_pattern` not advancing parser correctly.

## [0.6.2] - 2023-11-21

- Escape database URLs properly.
- Set defaults for Postgres `host` and `port`.

## [0.6.1] - 2023-11-14

- Import `validate_call` from Pydantic root module due to breaking rename.

## [0.6.0] - 2023-11-07

- Replace `ClassPath` with Pydantic V2's `ImportString`.
- Export standard components from root module.
- Remove `ceres.standard` and move all classes into base modules.
- Run enabled subcomponents when a component is started.

## [0.5.1] - 2023-11-06

- Fix chart resizing.

## [0.5.0] - 2023-11-06

- Allow rendering a specific component as the dashboard.
- Allow specifying a `favicon`.
- Allow changing page `title` of the console, which will change the header and tab name.

## [0.4.0] - 2023-10-25

- Use `0.0.0.0` as default server host.
- Show connected/disconnected status in console, add animated status display.
- Fix `run` command not working without selector.

## [0.3.0] - 2023-10-25

- Allow passing one or more selectors to `ceres run` to start components immediately. For example, you can now run `ceres run all` to start all components `ceres run driver connection` to just start those components.
- Remove now redundant `--all` option for `ceres run`.
- Fix `Address.as_absolute`.

## [0.2.0] - 2023-10-24

- Allow bare `"all"` as an address selector. Disallow it as a component name or address.

## [0.1.2] - 2023-10-24

- Fetch version number from package metadata or `pyproject.toml` as a backup.
- Allow keyword-only arguments in procedures.
- Rename `args` to `arguments` in `ComponentConfig`, `Loader`, and procedure related code.

## [0.1.1] - 2023-10-23

* Move `crabee` and `a3` subprojects into their own repositories. 
* Change package location to the repository root so `subdirectory` is no longer required when specifying `ceres` as a dependency.

## [0.1.0] - 2023-10-23

**Full Changelog**: https://github.com/OOI-RCA-APL/ceres/commits/0.1.0
