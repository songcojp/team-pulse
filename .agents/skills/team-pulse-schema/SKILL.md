---
name: team-pulse-schema
description: Edit Team Pulse's linked organization JSON and reload the board. Use for Agent-assisted changes to departments, Bot assignments, reporting lines, and visual chart groups.
---

# Edit the Team Pulse organization

For Agent Setup, follow the [proposal instructions](references/agent-setup.md) and the [proposal schema](../../../schemas/organization-proposal.schema.json). Use the supplied keys to create, rename, move and remove departments, groups and source nodes, manage membership, and set or clear role titles, departments and reporting lines. Only the owner-confirmed batch updates the board's portable profile. The linked files remain unchanged. Bot accounts are managed by Orca.

For direct edits to the linked source outside the app, use the steps below. For a new profile, initialize from the local roster with `node scripts/profile.mjs init <new-directory>`, validate it and link it only when requested.

1. Run `node scripts/profile.mjs status` from the Team Pulse checkout with Node.js 24 on the Orca host. Use the linked profile directory it reports. If there is no valid link, identify the intended profile before editing. Keep private profile data outside the plugin and public Git history.
2. Read `schemas/organization.schema.json` and the profile's `organization.json`. Edit the data directly. Preserve stable IDs, exact Bot names, and fields outside the request. `teams[].parent` points to a department ID. `roles[].team` points to a department ID. `roles[].reportsTo` takes a manager's role ID, `null` for a direct report to the Owner, or an omitted field for an unassigned role. Visual `units` must group members who report to the unit's manager. Check `projects.json` and `routing.json` for references when removing a role.
3. Validate the full candidate with `node scripts/profile.mjs validate <absolute-profile-directory>`. For a Git-managed profile, work in its source repository and follow its publication and sync workflow. For a local profile, stage the edit in a copy of the four-file directory, validate, then atomically replace the edited file after confirming the baseline is still current. Keep the existing link.
4. Run `node scripts/profile.mjs status` again, then refresh Team Pulse. The worker rereads the linked profile on every board read. In an approved development installation, `orca plugin dev request <plugin-key> board.read --json` also refreshes the worker and exposes the resulting organization. Verify the requested departments, membership, and reporting lines. Local chart overrides take precedence over linked defaults. Report any masked changes and preserve the overrides unless the user requested their removal.

Check nested groups against the ultimate manager. A source is a leaf without members. Move or detach dependents explicitly before removing a node. Preserve absent members and unrelated local edits. For suggestion-only requests, return the proposed changes for review before applying any profile edit. Report what validated and what the board showed after refresh.
