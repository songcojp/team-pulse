# Team Pulse

[简体中文](README.zh-CN.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

Team Pulse is an independent plugin for [Orca Desktop](https://github.com/stablyai/orca). See who owns a task, follow work across separate worktrees, and review the result from one dashboard.

![Team Pulse organization chart with member roles and reporting lines](docs/organization.png)

All screenshots use a fictional roster, simulated tasks and sample messages. The dashboard itself uses your local roster.

## Main features

- **Organization chart.** Follow reporting lines and team groups. Filter by department or click a Bot to see its responsibilities, status and work in a dialog. Close it to return to the same spot on the chart. In edit mode, clicking a Bot selects it for changes.
- **Edit structure.** Initialize unassigned Bots, drag a member to its manager or change its department and manager together.
- **Agent setup.** Describe both kinds of changes in one request or leave the description blank for activity-based suggestions. Review the result before applying it.
- **Live event trails.** A moving highlight marks working Bots. When one Bot contacts another, the sender lights up, a color-coded trail travels to the recipient, and the recipient pulses. The path shows direction for the rest of the 60-second activity window. A warning icon pulses on blocked tasks and their Bots, even when other work continues. Preview the animation on demand. Reduced-motion settings show static paths.
- **Dispatch and review.** Turn goals into assignments with dependencies, track items and subtasks, and accept reports or send them back for revision.

| Team groups | Edit structure |
| --- | --- |
| ![Reporting chart with manager-to-member lines and role responsibilities](docs/reporting.png) | ![Reporting chart in edit mode with member, manager and department controls](docs/reporting-edit.png) |
| **Describe the structure** | **Preview the proposal** |
| ![Department instructions](docs/describe-en.png) | ![New departments and membership changes](docs/preview-en.png) |
| **Live event trails** | **Owner command center** |
| ![Color-coded dispatch, collaboration and message paths](docs/flow.png) | ![Assignment plan and review status](docs/command.png) |
| **Assign a task** | **Bot collaboration history** |
| ![New task addressed to a sample bot](docs/assign.png) | ![Collaboration history](docs/preview.png) |

[View the collapsed task list](docs/collapsed.png)

## Install

Find **Team Pulse** by `songcojp` in Orca’s community catalog. Check the [listing status](https://orca.dev/plugins/songcojp/team-pulse) for indexing delays. For the [latest GitHub release](https://github.com/songcojp/team-pulse/releases/latest), run `orca plugin install songcojp/team-pulse --json` or use the packaged ZIP below.

Use Orca Desktop **1.4.323 or newer**, with its local CLI available as `orca` on Windows. Windows is the verified platform. The packaged plugin needs no npm install.

1. Extract the plugin ZIP anywhere. Open a terminal in the directory containing `orca-plugin.json`.
2. Inspect the package and review its permissions before installing.

```sh
orca plugin inspect . --json
orca plugin install . --json
```

3. If prompted, review the approval request and follow the command printed by your local CLI. Select **Team Pulse** in the sidebar, or choose **+ → Team Pulse** in the tab bar. If the package has no sender workspace, the first handoff registers a reusable **Team Pulse Dispatch** folder in Orca. Reload a development folder after moving it.

The plugin ID stays `pulse`. New dashboards use `.teampulse`. Existing `.orcapulse` files still open. Dashboard files carry no chat data.

## Try it

- **Choose a theme.** Choose Dark or Light for muted colors, or Bright Dark or Bright Light for stronger accents. Classic, Paper, Sage and Dusk remain available in the same top bar menu. The sidebar and dashboard share your choice across restarts.
- **Explore the chart.** The board checks local Bots when it opens. Bots on paired machines are excluded from the chart and chat matching. After adding or removing Bots, click **Refresh Bots** to update the chart. Task updates preserve your zoom and position. Use the department filter to locate members while keeping reporting lines visible. Drag the background to pan, zoom with the wheel or pinch, and press Home to reset. Collapse the chart for a larger task list.
- **Choose a conversation.** Open chat focuses the bot’s Home chat. A history entry opens its own chat. Message sends to Home. Assign task starts a separate handoff. Either send can start real agent work.
- **Expand tasks.** Choose **Expand all** or **Collapse all** above the task list. New tasks follow the saved setting. Click a title to toggle one task and open its chat from the details. Linked subtasks can open their parent item’s chat.
- **Follow the work.** Items, dispatched subtasks and chats have separate records. A lead can have a quiet Home chat and active workers elsewhere. The dashboard keeps open items and recent activity, with separate item and subtask filters. Completed work normally remains visible for 24 hours.
- **Review a goal.** Open **Command** at the top right, or below the title in a narrow sidebar. You can also click the owner. Enter one objective per line and choose **Build plan**. Local rules suggest recipients without sending anything. Review up to 12 steps, edit assignments, set priority and a deadline, and choose dependencies. Dispatch starts the independent steps. Accepting a prerequisite automatically sends the next eligible task with report excerpts.

### What counts as completed?

A delivery receipt only confirms submission. A tagged item with a completion note can enter review. Check the evidence, request a revision in a fresh chat or accept the step. If a bot omits its tag, verify the result in its chat and record it manually. Check an uncertain delivery before resending. Progress measures accepted steps. The objective closes when all steps have been accepted.

## Team setup and languages

Choose **System** or one of nine languages from the top bar. The sidebar and dashboard share the preference.

On a fresh install with no team profile, local Bots start under the owner in **Ungrouped**. New Bots follow that default on refresh. Explicit edits, including unassigned members, survive refresh. Setup sends no messages. The planner recognizes names and specialties. Review every suggestion and assign unresolved steps manually. Agent choices come from observed local bindings. Verify model access before confirming a switch.

Open **Edit structure** to place unassigned Bots under the owner without changing existing lines. Dragging a member to a manager saves the new reporting line immediately. Use the dropdowns to edit the manager and department together, then save. Selecting **Unassigned** removes a reporting line. Group labels cannot receive tasks.

Choose **Agent setup** in the editor. Pulse uses the active coordinator when available, or another active local Bot. You can also choose a helper yourself. Try “Create Mobile under Engineering. Move 10 and 11 to Mobile and have both report to 02. Create a Delivery group under 02 with those members and add a Library source inside it.” Departments define membership. Groups and sources appear on the chart. You can rename, move or remove nodes, edit titles and clear assignments. Removing a role leaves the Orca Bot account intact. Reassign dependents before deleting a node. Leave the description blank for suggestions based on roles and 30 days of dispatch and collaboration counts. You can accept those suggestions individually.

Text requests use the Team Pulse schema skill. They send up to 4,000 characters, member names, titles and current structure to a new Orca chat. Review the proposal, confirm the batch, and select **Save**. Pulse validates and saves the edited organization in the board’s portable profile, then refreshes the chart. If you change the linked organization file or relink a profile, Pulse loads the linked organization again.

From a Team Pulse checkout, invoke [`$team-pulse-schema`](.agents/skills/team-pulse-schema/SKILL.md) to edit the linked `organization.json` directly, validate the profile, and reload the board.

The [organization schema](schemas/organization.schema.json) and [text proposal schema](schemas/organization-proposal.schema.json) use JSON Schema 2020-12. Pulse also checks references, cycles, depth and stale proposals.

**Optional team profile** · From the extracted package or source checkout, use Node.js 24. Keep the profile outside the plugin and any public repository. The [fictional example](examples/demo) is never linked automatically.

```powershell
node scripts/profile.mjs init "$env:APPDATA\MyTeam"
# Edit the four JSON files before linking
node scripts/profile.mjs validate "$env:APPDATA\MyTeam"
node scripts/profile.mjs link "$env:APPDATA\MyTeam"
node scripts/profile.mjs status
```

- `organization.json` maps stable role IDs to exact Bot names and teams. Teams accept an optional `parent` team ID and a name string or language map with an English fallback. Roles accept `reportsTo` with a manager's role ID or `null` for the Owner. Omit it to leave reporting unassigned. Dashboard edits override the linked profile locally.
- In the same file, set a role’s optional `title` for display and add `units` to group a manager’s reports. For example, `{"id":"studio","name":"Studio","parent":"lead","members":["artist"]}` groups the artist under the lead. A parent can also be a group ID. Members must report to the nearest manager in the branch. Use `"kind":"source"` without members for a source label. These nodes do not create Bots, connect accounts or receive tasks.
- `projects.json` matches literal keywords in ordered `project`, `service` and `specialty` rules. Use `coordinator` for unmatched work, `reporter` for final summaries and `redesign` for two sequential review roles. Prefix a task with a role ID and a colon to assign it directly.
- `routing.json` lists model choices and allowed IDs by role, for example `{"version":1,"models":[{"id":"fast","label":"Fast","agent":"provider","model":"model-id","effort":"high"}],"allow":{"member-1":["fast"]}}`. Replace placeholders with valid local values. Effort is optional. Missing or empty permissions disable switching.
- `preferences.json` sets defaults for `ownerName`, `language`, `theme` (`classic`, `paper`, `sage`, `dusk`, `dark`, `light`, `dark-bright` or `light-bright`), `showCompleted`, `tasksExpanded` and `chartCollapsed`. Existing local choices take precedence.

The worker reloads linked files on refresh. If the link breaks, the board keeps the last valid chart and disables agent switching. The default Windows link is `%APPDATA%\Team Pulse\source.json`. Use `node scripts/profile.mjs export <new-directory>` for just the four linked files, `import <directory>` for a managed copy or `unlink` to return to generic defaults. Unlinking removes profile restrictions.

## Backup and migration

Open the local 0.18.0 or newer dashboard once **before removing it**. On the same Orca profile, an empty Git or marketplace installation (`songcojp.pulse`) automatically copies the local setup (`local.pulse`). Existing destination data wins. Check your chart and Command history before retiring the old installation. Use only one copy for dispatch. Queued or in-flight steps from a transfer require manual review.

Orca stores the active settings under `pulse.v2`. Team Pulse also keeps a private recovery file per installation in `team-pulse/recovery` under Orca’s data root, including custom `ORCA_USER_DATA_PATH` roots. This copy survives uninstall. It includes the last valid team profile, local edits, drafts, pins, preferences, goals and reviews. Bot accounts, actual conversations and Orca task databases stay in Orca. Keep these files private. Moving a backup to another machine does not recreate Bots or change their IDs.

For an independent backup, use Node.js 24 from the extracted package. Choose a new file outside the installation. These examples back up the local copy and restore to the marketplace copy.

```powershell
node scripts/profile.mjs backup "$HOME\Team-Pulse.json" --local
node scripts/profile.mjs restore "$HOME\Team-Pulse.json" --marketplace
orca plugin restart songcojp.pulse
node scripts/profile.mjs backup-status --marketplace
```

For an existing destination, use `--replace` only after checking the target. A pre-restore copy is saved first. If the destination changes before restart or the staged file is damaged, `backup-status` lists the skipped file under `skipped`. A restored profile works independently of the original directory. Run `link` again to resume external updates.

English · 简体中文 · 繁體中文 · 日本語 · 한국어 · Español · Français · Deutsch · Português (Brasil)

The language setting changes interface labels and suggested step text. Bot names, messages, user content and model IDs keep their original text. Language support does not imply full natural-language routing for every language.

## Access and privacy

This is a **trusted Node worker** running with your OS account. It uses Orca’s local CLI, opens workspaces and chats, reads agent status and stores preferences, dispatched goals, reports and review decisions in plugin storage. A confirmed agent change updates the bot’s real default. Requests sent to bots may go to the configured model provider.

For data missing from the plugin API, Pulse reads local SQLite metadata under the active Orca data root in read-only mode. It correlates workspace, chat, item and dispatch IDs and reads up to 1,600 characters of matching completion notes. It does not query message bodies from SQLite. The chat CLI may return text, which is discarded before sending history metadata to the panel. Schema changes or an ambiguous profile may produce partial results. Treat live screenshots and logs as private.

## Build and test

Use Node.js 24, npm and the Orca CLI in a source checkout.

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run test:ui
orca plugin check dist/pulse --json
```

The build writes the installable directory to `dist/pulse`. Edit `src/` and `worker/`, then rebuild both generated HTML entry points. The browser tests use a stub host and generate screenshots in `artifacts/`. They do not send real bot messages. To contribute translations, update the matching keys and placeholders in `src/locales/` and run both test suites.

## Release automation

Update the manifest, package and lockfile versions together and rebuild before merging to `main`. [Team Pulse release](https://github.com/songcojp/team-pulse/actions/workflows/marketplace.yml) validates pull requests with the build, test suite and Orca CLI checks, and on `main` publishes a new version tag, plugin ZIP, source ZIP and checksums. Keep the `orca-plugin` topic on the public repository.

After publishing a release, the workflow polls the Orca community catalog until the new version is indexed, then rechecks every two hours for 48 hours. In Actions, run **check** for a fresh lookup or **publish** on `main` to retry an unpublished version. Published tags stay fixed.

To upgrade an existing `songcojp.pulse` installation in place without uninstalling or losing saved data, run `npm run plugin:upgrade` from a checkout (pass `-- --backup <file>`, `-- --environment <selector>`, `-- --no-wait`, `-- --dry-run` or `-- --json` as needed). It waits for community catalog indexing when the target version is not listed yet, updates the plugin, and restarts the worker.

## License

[MIT](LICENSE) © 2026 Team Pulse contributors. Bundled libraries retain their [own license notices](THIRD_PARTY_NOTICES.txt).
