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

Use Orca Desktop **1.4.323 or newer**, with its local CLI available as `orca` on Windows. Windows is the verified platform. The packaged plugin needs no npm install.

1. Extract the plugin ZIP to a permanent directory. Open a terminal in the directory containing `orca-plugin.json`.
2. Inspect the package and review its permissions before installing.

```sh
orca plugin inspect . --json
orca plugin install . --json
```

3. If prompted, review the approval request and follow the command printed by your local CLI. Select **Team Pulse** in the sidebar, or choose **+ → Team Pulse** in the tab bar. Use **Open dashboard** in the sidebar to register the packaged workspace before the first handoff.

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

On first use, local bots appear in **Ungrouped**. No naming convention is required. The planner recognizes names and specialties. Review every suggestion and assign unresolved steps manually. Agent choices come from observed local bindings. Verify model access before confirming a switch.

Open **Edit structure** to place unassigned Bots under the owner without changing existing lines. Dragging a member to a manager saves the new reporting line immediately. Use the dropdowns to edit the manager and department together, then save. Selecting **Unassigned** removes a reporting line. Group labels cannot receive tasks.

Choose **Agent setup** in the editor and select an active Bot. Try “Create Mobile under Engineering. Move 10 and 11 to Mobile and have both report to 02.” Omitted fields stay unchanged. Leave the description blank for suggestions based on roles and 30 days of dispatch and collaboration counts. You can accept those suggestions individually.

Text requests send up to 4,000 characters, member names, titles and current structure to a new Orca chat. Check the chart and changes, then confirm the batch or revise the description. Only confirmation updates the local chart. The linked profile stays unchanged.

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

The worker reloads linked files on refresh. If a linked file is invalid or missing, the board warns you and disables switching. The link lives in `%APPDATA%\Team Pulse\source.json` on Windows. Use `node scripts/profile.mjs export <new-directory>` to save only the four files, `import <directory>` to link a managed copy or `unlink` to return to generic defaults. Unlinking removes profile restrictions. Exports can contain private team data. Chats, goals and individual overrides stay in Orca.

Choose **System** or one of nine languages from the top bar. The sidebar and dashboard share the preference.

English · 简体中文 · 繁體中文 · 日本語 · 한국어 · Español · Français · Deutsch · Português (Brasil)

The language setting changes interface labels and suggested step text. Bot names, messages, user content and model IDs keep their original text. Language support does not imply full natural-language routing for every language.

## Access and privacy

This is a **trusted Node worker** running with your OS account. It uses Orca’s local CLI, opens workspaces and chats, reads agent status and stores preferences, dispatched goals, reports and review decisions in plugin storage. A confirmed agent change updates the bot’s real default. Requests sent to bots may go to the configured model provider.

For data missing from the plugin API, Pulse reads the default local SQLite profile in read-only mode. It correlates workspace, chat, item and dispatch IDs and reads up to 1,600 characters of matching completion notes. It does not query message bodies from SQLite. The chat CLI may return text, which is discarded before sending history metadata to the panel. Schema changes or a different host profile may produce partial results. Treat live screenshots and logs as private.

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

## License

[MIT](LICENSE) © 2026 Team Pulse contributors. Bundled libraries retain their [own license notices](THIRD_PARTY_NOTICES.txt).
