# Team Pulse

[English](README.md) · [MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)

Team Pulse 是适用于 [Orca Desktop](https://github.com/stablyai/orca) 的独立插件。你可以在同一块看板上查看 Bot 分工、跟踪独立工作区里的子任务、分派目标和验收成果。

![Team Pulse 组织架构图和部门筛选](docs/organization.png)

图中项目、Bot、任务与协作内容均为演示数据。运行时会读取本机的实际名录。

## 主要功能

- **组织架构**　沿连线查看直属上级和团队分组。用部门筛选定位成员，点击 Bot 在弹窗中查看职责、状态和任务。关闭后回到图中原位。编辑架构时，点击 Bot 仍用于选中要调整的成员。
- **编辑架构**　初始化待分配成员，拖拽调整上级，或同时保存一个成员的直属上级和部门。
- **Agent 辅助设置**　用一段话描述部门和汇报关系，或留空获取协作建议。先核对提案再确认应用。
- **动态事件流光**　工作中的 Bot 卡片边缘有流光。真实派工、协作和消息会依次点亮发送方、传递路径和接收方，按颜色区分事件类型。最近 60 秒的路径持续显示流动方向。受阻任务和对应 Bot 会显示脉动警告图标，即使该 Bot 同时有任务在进行也会提示。支持手动预览，系统启用减少动态效果时显示静态提示。
- **目标派发与汇报验收**　拆分目标、设置依赖、跟踪事项和子任务，逐项验收报告或退回修订。

| 团队分组 | 编辑架构 |
| --- | --- |
| ![按直属上级排列 Bot 并显示职责](docs/reporting.png) | ![成员、直属上级和部门选择框](docs/reporting-edit.png) |
| **描述组织结构** | **预览拟应用的结构** |
| ![输入部门调整说明](docs/describe-zh-CN.png) | ![预览新增部门和成员调整](docs/preview-zh-CN.png) |
| **动态事件流** | **指挥中心** |
| ![派工、协作和消息的流光路径](docs/flow.png) | ![目标分工和验收进度](docs/command.png) |
| **任务派发** | **协作记录** |
| ![给 Bot 派工的表单](docs/assign.png) | ![指定 Bot 的协作记录](docs/preview.png) |

[查看折叠后的任务列表](docs/collapsed.png)

## 安装

在 Orca 社区插件目录中搜索 **Team Pulse**，确认发布者为 `songcojp`。可在[上架状态页](https://orca.dev/plugins/songcojp/team-pulse)查看收录进度。安装 [GitHub 最新发布版](https://github.com/songcojp/team-pulse/releases/latest)可运行 `orca plugin install songcojp/team-pulse --json`，也可按下文安装 ZIP 包。

需要 Orca Desktop 1.4.323 或更高版本和本地命令行工具。已在 Windows 验证。安装预构建包无需 npm。

1. 将插件 ZIP 解压到任意目录，进入含有 `orca-plugin.json` 的文件夹。
2. 检查安装包和权限，再执行安装。

```sh
orca plugin inspect . --json
orca plugin install . --json
```

3. 如需授权，请核对权限，按本机 CLI 返回的指纹命令操作。从侧栏打开 **Team Pulse**，或在标签栏选择 **+ → Team Pulse**。首次派工时若插件缺少工作区，会在 Orca 中注册可复用的 **Team Pulse Dispatch** 文件夹。使用开发目录时，移动目录后需重新加载。

插件 ID 保持为 `pulse`。新看板使用 `.teampulse`，仍能打开旧的 `.orcapulse` 文件。看板文件不存放聊天数据。

## 日常使用

- **切换主题**　在顶部选择低饱和的「深色」「浅色」，或强调色更鲜明的「深亮」「浅亮」。原有的「经典深蓝」「暖纸」「雾绿」「暮紫」仍可使用。侧栏与主看板共享选择，重启后仍会保留。
- **查看团队**　打开看板时检查一次本机 Bot 名单，配对设备上的同名 Bot 不参与架构和会话匹配。增减 Bot 后，点击顶部「刷新 Bot 名单」，组织图会重新排布并调整视野。仅任务状态变化时，保留手动缩放和位置。在顶部按部门筛选，保留完整的汇报路径。拖动背景平移，滚轮或双指缩放，按 Home 恢复全景。可收起组织图，扩大任务列表空间。
- **打开对话**　成员详情直达主会话，历史记录跳到指定对话。发送消息沿用主会话，派工创建新会话。两种发送都可能启动真实的 Agent 工作。
- **展开任务**　在任务列表顶部选择「全部展开」或「全部折叠」。新任务会沿用已保存的显示方式。点击任务标题可单独切换，展开后可打开对应会话。与事项关联的子任务可打开所属事项的会话。
- **跟踪进度**　会话、事项和子任务分开记录。即使主会话空闲，独立工作区的子任务仍可显示为进行中。未结事项持续显示，已结束的事项和子任务保留近 24 小时。
- **拆分目标**　点击右上角的「指挥中心」（窄侧栏中位于标题下方），或点击顶层负责人。每行输入一个目标。自动拆分在本机匹配岗位，预览不会投递。每次最多 12 项，可调整负责人、优先级、截止日期和依赖关系。确认派发后，互不依赖的任务依次发送，可以并行执行。

### 汇报和验收

「已受理」仅代表 Orca 接收了请求。Bot 在任务会话创建带有派工编号的事项，用 `--item` 关联子任务，完成后通过 `orca bot item done <编号> --note` 提交证据。插件读取匹配的结项说明供负责人验收。若编号缺失，请在任务会话核实后补录。投递不明时，先检查对话以免重复派工。

退回重做会保留原报告，另开会话发送修订要求。验收通过后，满足条件的后续任务自动发出，并附前序汇报摘要。全部步骤验收后归档。进度按已验收步骤的比例计算。

## 团队配置与语言

顶部语言菜单支持跟随系统和九种语言，侧栏与主窗口共享设置。

全新安装且没有团队配置时，本机 Bot 自动归入「未分组」，直接向负责人汇报。新增 Bot 刷新后沿用这个默认值。手动调整和明确设为「未分配」的关系会保留。初始化不会发送消息。派工建议可匹配 Bot 名称和专长，未匹配的步骤需手动指定。可选模型来自本地已观察到的绑定，确认切换前请核实模型权限。

打开「编辑架构」，可将待分配成员挂到负责人下，保留已有的汇报关系。拖动成员到新上级会立即保存。用下拉框可同时调整直属上级和部门，点击保存后一并生效。选择「未分配」可解除汇报关系。分组节点用于展示，不能接收任务。

在编辑区打开「Agent 辅助设置」。Pulse 优先使用可用的协调 Bot，也可自动使用其他可用的本地 Bot，或由你指定。可输入「在研发部下新建移动端部门，把 10 和 11 调入该部门，两人都向 02 汇报。在 02 下新建交付分组，把这两人放入组内，再在组内添加素材库数据源」。部门定义成员归属，分组和数据源会显示为图中节点。可重命名、移动或移除节点，调整岗位名称、分组成员和汇报关系，也可解除分配。移除岗位会保留 Orca 的 Bot 账号。删除节点前请先处理依赖关系。描述留空时，可根据岗位和近 30 天的派工、协作计数获取建议并逐项选择。

文字模式使用 Team Pulse 的 Schema 技能，将描述（最多 4,000 字符）、成员姓名、岗位名和当前架构发到新的 Orca 会话。点击「查询状态」查看提案，确认整批变更后点击「保存」。Pulse 会校验架构并保存到看板的可移植配置，然后自动刷新。修改关联的组织配置文件或重新关联配置后，Pulse 会重新读取关联文件。

在 Team Pulse 源码目录中调用 [`$team-pulse-schema`](.agents/skills/team-pulse-schema/SKILL.md)，即可直接编辑关联的 `organization.json`、验证配置并刷新看板。

[组织配置 Schema](schemas/organization.schema.json) 和 [文字提案 Schema](schemas/organization-proposal.schema.json) 使用 JSON Schema 2020-12。插件还会检查引用、循环关系、部门深度及提案是否过期。

**可选团队配置** · 在解压目录或源码目录使用 Node.js 24。请将配置保存在插件和公开仓库之外。[虚构团队示例](examples/demo)不会自动启用。

```powershell
node scripts/profile.mjs init "$env:APPDATA\MyTeam"
# 编辑四个 JSON 文件后再关联
node scripts/profile.mjs validate "$env:APPDATA\MyTeam"
node scripts/profile.mjs link "$env:APPDATA\MyTeam"
node scripts/profile.mjs status
```

- `organization.json` 将固定岗位 ID 映射到 Bot 完整名称和部门。部门可用 `parent` 指定上级，名称支持字符串或含英文回退的多语言对象。岗位可用 `reportsTo` 指定直属上级的岗位 ID，填 `null` 表示直接向 Owner 汇报，省略则待分配。看板编辑以本机配置为准。
- 同一文件中，岗位可用 `title` 设置汇报图显示名。用 `units` 数组分组，例如 `{"id":"studio","name":"设计中心","parent":"lead","members":["artist"]}` 将设计师放在负责人下的设计中心。上级也可填另一分组的 ID，成员的 `reportsTo` 需指向该分支最近的上级岗位。仅标注信息来源时设为 `"kind":"source"`，省略成员。这些节点不会新增 Bot、连接账号或接收任务。
- `projects.json` 按顺序匹配项目、业务和专长关键词，对应 `project`、`service` 和 `specialty`。可指定兜底协调人 `coordinator`、最终汇报人 `reporter` 和改版的两位前置负责人 `redesign`。任务开头可用岗位 ID 加冒号直接指定。
- `routing.json` 定义模型和各岗位可选项。示例为 `{"version":1,"models":[{"id":"fast","label":"Fast","agent":"provider","model":"model-id","effort":"high"}],"allow":{"member-1":["fast"]}}`。请替换成本机可用值，`effort` 可省略。未授权或空列表会禁用切换。
- `preferences.json` 提供 `ownerName`、`language`、`theme`（`classic`、`paper`、`sage`、`dusk`、`dark`、`light`、`dark-bright` 或 `light-bright`）、`showCompleted`、`tasksExpanded` 和 `chartCollapsed` 的默认值。已有本地偏好优先。

刷新看板即可读取更新。关联文件损坏或缺失时，保留上一次有效架构并禁用模型切换。Windows 默认关联记录位于 `%APPDATA%\Team Pulse\source.json`。用 `node scripts/profile.mjs export <新目录>` 仅导出四份关联文件，`import <目录>` 导入独立副本，`unlink` 恢复通用默认行为并解除配置限制。

## 备份与迁移

**移除本地版之前，先打开一次 0.18.0 或更新版本的本地看板。** 在同一 Orca 用户配置下，首次启用且没有数据的商城版或 Git 版（`songcojp.pulse`）会自动迁移本地版（`local.pulse`）数据。已有目标数据时不会覆盖。核对架构和指挥中心记录后再停用旧版。只用一个版本派工，迁移时排队或发送中的步骤需手工核实。

Orca 在插件存储的 `pulse.v2` 中保存当前数据。插件也会在 Orca 数据根目录的 `team-pulse/recovery` 下按安装身份保存独立恢复副本，支持 `ORCA_USER_DATA_PATH`。卸载后副本仍保留，包含上次有效团队配置、手动调整、草稿、置顶、偏好、目标和验收记录。请妥善保管。Bot 账号、会话正文和任务数据库由 Orca 管理，跨机恢复不会创建 Bot 或重新匹配不同的 Bot ID。

如需独立备份，在解压目录用 Node.js 24 执行以下命令。备份请使用插件目录以外的新文件。以下示例从本地版备份并恢复到商城版。

```powershell
node scripts/profile.mjs backup "$HOME\Team-Pulse.json" --local
node scripts/profile.mjs restore "$HOME\Team-Pulse.json" --marketplace
orca plugin restart songcojp.pulse
node scripts/profile.mjs backup-status --marketplace
```

目标已有数据时，核实后才可追加 `--replace`。插件会先备份目标。若重启前目标发生变化或待恢复的文件损坏，插件会跳过恢复，运行 `backup-status` 可在 `skipped` 中查看相应文件。恢复后的配置不依赖原目录。再次执行 `link` 可恢复外部配置同步。

简体中文 · 繁體中文 · English · 日本語 · 한국어 · Español · Français · Deutsch · Português (Brasil)

语言选择会更新界面和自动建议的步骤文案。Bot 名称、用户输入、任务原文和模型标识保留原样。不同语言的自然语言派工关键词覆盖范围有差异。

## 数据与权限

插件以当前用户权限运行可信 Node 工作进程。它调用本机 CLI，打开工作区和对话、读取 Agent 状态，并在插件存储中保存偏好、已派目标、报告与验收记录。确认切换 Agent 会修改 Bot 的默认绑定。投递给 Bot 的内容可能由其配置的模型服务处理。

对插件 API 未提供的数据，插件以只读方式查询当前 Orca 数据根目录下的 SQLite 元数据，按工作区、会话、事项与派工编号匹配记录，读取相关结项说明的前 1,600 个字符。不会查询 SQLite 消息正文。聊天列表命令可能返回问答内容，面板只接收所需的历史元数据。宿主数据库结构变化或无法确定用户配置时可能导致记录不全。请勿公开真实看板截图和日志。

## 从源码构建

开发环境使用 Node.js 24、npm 和 Orca CLI。

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run test:ui
orca plugin check dist/pulse --json
```

构建目录为 `dist/pulse`。修改 `src/` 或 `worker/` 后重新构建。浏览器测试使用模拟宿主，不会给真实 Bot 派工，截图保存在 `artifacts/`。翻译文件在 `src/locales/`，修改时请保留占位符并运行两组测试。

## 自动发布

同步更新插件清单、package.json 和锁文件版本，重新构建后合并至 `main`。[Team Pulse release](https://github.com/songcojp/team-pulse/actions/workflows/marketplace.yml) 会在拉取请求上运行构建、测试和 Orca CLI 校验，并在 `main` 上发布新版本标签、插件包、源码包和校验文件。公开仓库需保留 `orca-plugin` 主题。

发布新版本后，工作流会轮询等待 Orca 社区插件目录完成收录，并在 48 小时内每两小时复查一次。可在 Actions 手动运行 **check** 查询状态，或在 `main` 上运行 **publish** 重试尚未发布的版本。已发布的标签不会移动。

升级已安装的 `songcojp.pulse` 时，可在源码目录运行 `npm run plugin:upgrade`（按需追加 `-- --backup <文件>`、`-- --environment <目标>`、`-- --no-wait`、`-- --dry-run` 或 `-- --json`），无需卸载插件即可原位更新并保留全部本地数据。若社区目录尚未收录目标版本，脚本会自动等待收录完成后执行更新并重启工作进程。

## 许可证

[MIT](LICENSE) © 2026 Team Pulse contributors。随包提供的依赖保留其[第三方许可证声明](THIRD_PARTY_NOTICES.txt)。
