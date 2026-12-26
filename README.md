# kilon.agent-vscreen — Agent-VScreen 后台操作（AiCode 移植版）

把 Operit 的 `agent-vscreen-1.4.1.toolpkg`（`com.kilon.agentvscreen`）移植为 AiCode 插件。

- 插件 id：`kilon.agent-vscreen`（`publisher` = `kilon`，与 id 第一段一致）
- 版本：`1.4.1`（沿用原包版本号）
- 安装包：`~/workspace/.artifacts/kilon.agent-vscreen_1.4.1.zip`
- 侧载副本：`~/.aicode/plugin-dev/agent-vscreen/`（「设置 → 插件 → 开发者侧载 → 开发中」）
- 源码：`~/workspace/agent-vscreen-aicode/`

## 与原包的对应关系

| 原包（Operit ToolPkg） | 本插件（AiCode） |
| --- | --- |
| `manifest.json` + `subpackages` | `plugin.json`（`contributes.tools` / `skills`、`configPage`） |
| `Tools.Net.http` | `src/main.js` 里的 fetch 垫片（`Tools.Net.http` 同名） |
| `Tools.SoftwareSettings.writeEnvironmentVariable` | 写入 `host.secrets`（`VSCREEN_TOKEN`）+ `dataDir/config.json`（`base_url`） |
| `NativeInterface.registerImageFromBase64` | 把截图写到 `dataDir/shots/*.jpg`，文字里返回该路径，用 `viewImage` 看 |
| `getEnv` / `getLang` | `getEnv` 读内存配置 / 环境变量；`getLang` 固定 `zh` |
| 工具 `vscreen` / `vscreen_configure` / `usage_advice` | `tools.vscreen` / `tools.vscreen_configure` 两个工具 + 技能 `vscreen-guide`（内嵌 usage_advice 全文） |
| Operit 的 EnvironmentVariable 设置界面 | 插件配置页 `pages/config.html`（保存令牌、测试连接、执行调试命令、预览截图） |

`dist/agent_vscreen.js` 是原包 `dist/packages/agent_vscreen.js` 的原样拷贝（未改一行），只在其外做垫片，所以原包的请求签名（`X-VScreen-Sign`）、`/v2/ping` 找端口、错误码与提示文案全部照旧。

## 目录

```
agent-vscreen-aicode/
├── plugin.json
├── dist/main.js              # AiCode 运行时入口（NDJSON JSON-RPC，零依赖）
├── dist/agent_vscreen.js     # 原包逻辑，原样拷贝
├── src/main.js               # 源码，改这里再 cp 到 dist/main.js
├── schemas/*.input.json      # 两个工具的参数 schema
├── skills/vscreen/SKILL.md   # 把 usage_advice 变成技能，AI 按需加载
├── pages/config.html + pages/assets/config.js   # 配置页
└── icons/icon.png            # 由原包 resources/logo.svg 转的 160px PNG（清单 icon 不支持 SVG）
```

## 构建 / 打包

无第三方依赖，`dist/main.js` 就是 `src/main.js` 的拷贝：

```bash
cd ~/workspace/agent-vscreen-aicode
cp src/main.js dist/main.js
zip -r -X ../.artifacts/kilon.agent-vscreen_1.4.1.zip plugin.json dist schemas skills pages icons
rsync -a --delete ./ ~/.aicode/plugin-dev/agent-vscreen/     # 或 cp -a
```

## 使用

1. 「设置 → 插件 → ＋」导入 `.artifacts/kilon.agent-vscreen_1.4.1.zip`，安装并启用（或者用开发者侧载里的「开发中 → agent-vscreen → 安装」）。
2. 打开插件详情 →「插件配置」页，粘贴 Agent-VScreen 的令牌（`avs_xxx_xxx`），点「保存并测试连接」。
   也可以让 AI 调 `plugin__kilon_agent_vscreen__vscreen_configure` 保存。
3. 之后让 AI 调 `plugin__kilon_agent_vscreen__vscreen`，`command` 写 `guide` 看用法，再 `launch <应用>`。

## 已知限制（诚实说明）

- **没能在真机走通真实 Agent-VScreen 连接**：本机 `127.0.0.1:18765` 无服务，Shizuku 也未就绪，所以只用一个本地假 `/v2` 服务验证了请求/响应/截图落盘链路。
- 「把截图直接作为图片返回给模型」在 AiCode 的工具协议里没有对应字段（`host.tools.execute` 的 `images` 只对内置/MCP 工具生效，插件工具 handler 返回值只能是 JSON/文本），所以截图改成**落盘为容器文件 + 把路径写进返回文本**，AI 需要用 `viewImage` 工具看。这是与 Operit 原版最大的行为差异。
- 单次工具调用上限 120 秒（宿主硬限制），原包的 `read_timeout=330` 被压到 80 秒并加了预算判定，超时会在返回文本里明确说明并建议改用 `--stop` / `events`。
- `VSCREEN_URL` 的默认值仍是 `http://127.0.0.1:18765`（与 App 同机）；用 Tailscale 连别的手机时在配置页里改地址。
- 原包 `usage_advice` 里的「用 Operit 的环境变量」措辞已替换为 AiCode 的说法；工具名提示也已替换成本插件的 `plugin__kilon_agent_vscreen__*`。
