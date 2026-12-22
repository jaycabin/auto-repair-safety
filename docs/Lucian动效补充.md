# Lucian UX/UI 动效补充

- 日期：2026-12-22（在[页面重构](页面重构.md)之后）
- 需求：全局安装 `Seokwoooo/lucian-uxui` skill，并给 Windows exe 增加动效。
- 安装命令：`npx -y skills add Seokwoooo/lucian-uxui --global --yes`
- 安装位置：`~/.agents/skills/lucian-uxui`（本机 `/data/dsh/home/.agents/skills/lucian-uxui`，由 skills CLI 安装并链接到 75 个 agent：52 个 universal、23 个 symlink）；技能目录已识别。目录内自带 CLI：`lucian-uxui 1.2.0`、480 个元素、catalog 缓存 6 小时。源码：[Seokwoooo/lucian-uxui](https://github.com/Seokwoooo/lucian-uxui)，元素库：[lucianlabs.dev/uxui-prompt](https://lucianlabs.dev/uxui-prompt/)。
- 约束：只用该库 `get` 取回的两个元素源码，并保留 MIT 许可头；不把整套库引入运行时，不增加模拟数据或新功能。Skill 仅在设计阶段与本机开发时使用，exe 不加载 skill。
- 范围：`src/renderer/components/RollingStartButton.tsx`、`RollingNumber.tsx`、`styles/lucian.css`，以及 `LivePage.tsx`、`OverviewPage.tsx`、`main.tsx` 的接入；检测逻辑、数据、主进程不变。

## 1. 使用的元素

| 元素 | 用在哪里 | 保留的动效 | 适配 |
|---|---|---|---|
| [#009 Rolling label button](https://lucianlabs.dev/uxui-prompt/#009) | 实时画面的「开始监测 / 停止监测」主按钮 | 68px 胶囊；待机为墨线描边，运行后墨色填充自下而上覆盖（0.7s）；标签两行逐字上滚（0.55s，22ms 错峰）；圆形按钮悬停时上/出箭头轮换（0.55s，+80ms 延迟）；运行态圆形旋转 90°；按下缩放 0.96；弹簧/缓出曲线沿用元素值 | 原本 320×160 的展示框改为工具栏内联按钮，手机整行；颜色映射为项目的墨色/纸面/荧光黄；两个 faces 绑定真实状态 `开始监测 / 停止监测`，不保留 demo 的 on/off 文案；启动中用转圈替代箭头。仅空闲可见面（第一个 face）做逐字滚动，运行面的字保持不动，避免移出悬停时第二份字形在边缘露出（见第 4 节）。 |
| [#426 Stats](https://lucianlabs.dev/uxui-prompt/#426) | 总览的四项 KPI 数字（今日告警 / 待处理 / 今日已确认 / 今日误报） | 每个数字是一列 0–9 两遍的里程表；首次从 0 滚到目标值（1.3s，cubic-bezier(.25,1.12,.4,1)，逐位错峰 70ms）；数字变化时只滚到新值；鼠标悬停数字重播一整圈（900ms 内不重复），运行态仍减少动态 | 三列展示卡改为现有四列账簿中的大号数字；字号/分割线/配色沿用总览；数字来自真实事件，无虚构趋势；只渲染纯数字列，其余字符逻辑按元素通用实现保留；无障碍值由视觉隐藏文本给出，滚动体 `aria-hidden`。 |

元素使用报告（技能要求格式）：

- `#009 Rolling label button`: 实时画面的开始/停止监测主按钮；保留逐字上滚、填充升起、圆形箭头轮换与旋转；换成项目墨色/纸面/荧光黄，手机整行，并修复运行面悬停移出重影。https://lucianlabs.dev/uxui-prompt/#009
- `#426 Stats`: 总览 KPI 数字；保留逐位里程表、错峰落位、变更滚动与悬停整圈重播；保留四列大号账簿布局，数据为真实计数。https://lucianlabs.dev/uxui-prompt/#426

没有使用其他元素：页面切换、标签下划线、实时框/标签、通知与折叠区等已有动效由项目现有 CSS/React 实现；未为了凑数引入新组件或装饰。

## 2. 接入细节

### 2.1 开始/停止按钮

- 组件：`src/renderer/components/RollingStartButton.tsx`；样式：`src/renderer/styles/lucian.css` 的 `.lx-start*`。
- 状态来自真实监控：`aria-pressed={monitor.running}`，`monitor.starting` 时禁用并显示转圈；点击在 `monitor.running` 时调用 `stop()`，否则调用 `start()`。工具锁定逻辑复用原 `startDisabled`。
- 无障碍：按钮内文字（含两套 face）设为 `aria-hidden`，另提供当前状态的视觉隐藏文本；按钮可聚焦、可 Tab/Enter/Space 操作。启动时按钮短暂禁用会把焦点丢到 `body`；组件在启动结束后若焦点仍在 `body` 则把焦点还给按钮，因此键盘可连续 Enter 启动 → 停止。
- 布局：桌面位于实时画面上方工具栏右侧，按钮 68px 高，工具栏同高；手机（≤680px）按钮换到独占一行、撑满内容宽度，避免 354px 宽度下换行挤压。
- 悬停/聚焦：待机悬停逐字滚动、箭头轮换；运行悬停圆形与箭头仍动，文字面不做逐字滚动；聚焦环 2px、偏移 5px。

### 2.2 KPI 里程表

- 组件：`src/renderer/components/RollingNumber.tsx`；样式 `.lx-roll*`。
- 数据仍由 `OverviewPage` 的今日/待处理/确认/误报计数提供；只替换了数字的呈现，不增加请求、动画序列或模拟趋势。
- 首次显示：所有列从 0 滚到真实值；数值增加时（如新告警到来），已有列过渡到新值，新高位列从 0 入场；单位列按位值复用。
- 悬停：给数字本身加 `pointerenter`（只响应鼠标）重播一圈，900ms 冷却；无点击行为，不改变语义。
- 无障碍：视觉数字列 `aria-hidden`，同容器内有只给读屏的最终值文本；DOM 里同时存在 0–9 两遍仅是呈现层，不参与页面文本断言（旧测试不需要改动，因为 `npm test` 为逻辑测试）。
- 减少动态：`matchMedia('(prefers-reduced-motion: reduce)')` 为真时初始即落在目标值，不绑悬停重播；CSS 媒体查询也将过渡压到近零。

## 3. 与既有动效的关系

页面切换、导航下划线、总览状态盘进入/告警切换、数字柱条增长、实时标签淡入、告警条滑入、标签页、弹窗/Toast 等既有动效全部保留；Lucian 只负责两个元素对应的局部交互。所有动效仍由 `prefers-reduced-motion` 降级。

## 4. 过程中修复的问题

1. **悬停移出时出现重影**：运行态第二个 face 是绝对定位的 26px 高容器，内部字符列的 `::after` 第二份字形在悬停结束回滚时露出一截。修复为：每个 face 固定 `height: 26px` + `overflow: clip`；字符逐字滚动只作用于待机可见的第一个 face。修复后 150ms 与 650ms 的移出截图均无重影（390px 视口），空闲态与运行态悬停均单独检查。
2. **键盘连续操作失焦**：启动中按钮禁用导致焦点掉回 body；启动完成后自动归还焦点，连续 Enter 可启动和停止。
3. **手机按钮宽度**：68px 按钮在 390/375px 工具栏内换到整行，页面 scrollWidth 仍等于视口宽度。

## 5. 验证

环境：Chromium 148 预览（Playwright，演示模式），375×812、390×844、820×1000、1024×768、1440×900、1920×1080。

| 项 | 结果 |
|---|---|
| 类型检查 / 单元测试 / 完整构建 | `npx tsc --noEmit` 通过；`npm test` 6 文件 61 项通过；`npm run build` 通过 |
| 开始/停止 | 点击后 `aria-pressed` 变 true、可见面切到「停止监测」、`sr` 文本同步；再次点击回到「开始监测」；`monitor.starting` 时转圈并禁用；`start-monitor` testid 保留 |
| 键盘 | 聚焦后 Enter 启动，完成后焦点回到按钮，再按 Enter 停止；焦点环可见；`more` 菜单保持 Enter 打开、Esc 关闭 |
| KPI 数字 | 运行态 `--d` 到目标位（示例 7 → 17）；悬停约 150ms 处于回滚中（transform 变化），约 1.5s 回到原位；`aria-hidden` 与视觉隐藏值一致；减少动态模式下 `--d` 直接为目标值、悬停不再变化 |
| 悬停移出 | 修复后 390px 运行态移出 150ms/650ms 截图无重影；桌面 1440 亦无重影 |
| 移动 | 375/390 无横向溢出；按钮整行 354px；画面与工具栏未被挤出；More 浮层仍可用 |
| 焦点/状态 | 上述交互与现有 34 项浏览器回归（告警处理、筛选、区域绘制、规则保存等）无回归；无 console/page error |
| 设计检查 | `look.mjs` 在 1440/390 对总览、实时画面、事件中心、规则与区域、系统设置五页均 **No findings**（Lucian 接入后复检） |
| 主题 | 应用只有浅色纸面主题（深色仅画面与状态盘，不是可切换主题）；按现有令牌取色，未做暗色主题切换检查；已核对 375px、键盘、减少动态 |

## 6. 构建与交付

- 本轮代码提交：`a99611f`（接入）、`7eba600`（重影修复）、`9893ba2`（焦点归还）。
- Windows 构建：[Build Windows EXE #51038727067](https://github.com/jaycabin/auto-repair-safety/actions/runs/51038727067) — **全部步骤成功**（typecheck、61 项测试、renderer/Electron 构建、dev 与 packaged Electron 冒烟、NSIS/portable 打包、产物校验与 artifact 上传）。此前的接入 run #51036214831 与移出重影修复 run #51038102161 也均成功；最终 run 对应提交 `9893ba2`，包含 51038102161 之后的启动焦点归还修复。
- Packaged Electron 冒烟 **PASS**：`安修卫士.exe` 成功启动；窗口标题 `值班总览 · 安修卫士`，body 含新的五项导航；真实 ONNX 链路 `persons=3`，推理 312ms、IPC 往返 644ms；dev 冒烟同样 PASS（IPC 614ms）；无 console/page error。证据：[packaged 报告](verification/lucian-smoke-report-packaged.txt)、[dev 报告](verification/lucian-smoke-report-dev.txt)。
- 产物：Actions artifact `AutoRepairGuard-Windows-x64`（17539910174，451.2 MB），包含带本轮动效的 NSIS 安装版与便携版；不下载、不发送，也不自动替换 [Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0)（仍为初版界面构建）。
- 许可：Lucian UX/UI Prompt 1.2.0，MIT，Copyright (c) 2026 Seokwoooo；完整许可全文保存在 `src/renderer/assets/lucian-uxui-LICENSE.txt`，并列入 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。组件与样式文件保留原元素首行许可注释。

## 7. 未检查项与边界

- 未在真实触摸设备上做手势/长按测试；当前为桌面 Windows 鼠标键盘应用，线上无 hover 依赖关键操作（KPI 重播纯装饰）。
- 未测试暗色主题切换（产品当前无该功能）。
- 未验证安装向导在全新 Windows 机器上的执行、物理 USB 摄像头、真实 RTSP 相机与现场准确率；这些不属于本次动效改动。
- 未调整 [Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 的资产。
