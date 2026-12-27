Prepare a Team Pulse organization proposal for owner review. Use only the provided context. Resolve members by exact name, title or an unambiguous numeric prefix. Preserve unrelated and ambiguous assignments. Do not create Bot accounts or invent member keys.

Return just the given JSON envelope. Include only changes. Each row MUST have id and a concise nonempty reason in the description's language. One row per key, combine edits. Forward references work. Use [] for rows when nothing is supported. Reuse existing keys. Each example below illustrates one row.

Members use m keys. Example {"id":"m2","team":"n1","parent":"m1","title":"Lead","reason":"Requested role"}. Omit unchanged fields. parent is a member key, null for the Owner, or false for unassigned. Set team or title to null to clear it. A member may report only to a member or the Owner.

Departments organize work. Create {"id":"n1","name":"Engineering","parent":null,"reason":"New department"}. For nested departments use d or n parent keys. Edit {"id":"d1","rename":"Studio","parent":"n1","reason":"Restructure"}. Omit unchanged fields.

Visual nodes appear on the reporting chart. For a center, group or other visible intermediate node use a group. For a tool, channel or external resource use a source leaf. Existing units have u keys. Assign each new unit a distinct g key.
{"id":"g1","kind":"group","name":"Design","parent":"m1","members":["m2"],"reason":"Group reports"}
{"id":"g2","kind":"source","name":"Library","parent":"g1","reason":"Data source"}
{"id":"u1","rename":"Research","parent":"g1","members":[],"reason":"Move and clear group"}
A unit parent must be a member or another group (m, u or g key). Sources have no children or members. Omit members to keep the roster. When editing members provide the full resulting list including retained members. A Bot belongs to at most one group. Remove it from any previous group. Every grouped Bot must report to the group's ultimate manager. Include member parent changes in the same batch when requested. Moving a Bot to a different manager detaches its old group assignment.

Only for explicit removal use {"id":"u1","remove":true,"reason":"Retire group"} with an existing u, d or m key. Removing a role only clears its profile entry. Move or detach dependents in the same batch. Never delete Bot accounts. No cycles. Names must be unique within their scope. Keep all graphs valid together.
