# RELAP5 图形化工作台

这是一个本地 Windows 桌面软件，当前主界面先聚焦单个 RELAP5 算例：上传 `.i` 输入卡后运行时自动写为当前目录下的 `indta`，计算生成 `outdta` 和二进制 `rstplt`；如果同时选择上一算例的 `rstplt`，则按 RESTART/瞬态问题处理，运行前把该文件复制到 RELAP5 当前工作目录并命名为 `rstplt`。

界面左侧以项目树组织 `项目 -> 任务/Case`，每个任务对应一个单独 RELAP5 算例目录；中间编辑输入卡；右侧默认尝试加载当前任务目录或最新运行目录中的 `rstplt`，先选变量英文名，再选控制体/编号组合，然后可以新建多个画布绘制多张曲线图，并将每张图导出为 PNG；底部实时显示启动 `relap5.exe` 后的 stdout/stderr 命令行输出。

输入卡读取会自动处理 UTF-8 与 GB18030/ANSI 文本，RELAP5 控制台输出按 GB18030 流式解码，以避免中文注释或中文 banner 在界面中显示为乱码。

详细说明见：

```text
docs\用户手册.md
```

## 快速启动

```powershell
cd E:\RELAP5\relap5-gui
pnpm install
pnpm dev
```

如果已经构建过，也可以直接运行：

```powershell
cd E:\RELAP5\relap5-gui
.\node_modules\.bin\electron.cmd .
```

软件启动后会自动查找并加载当前工作区中的 `typpwr.i` 示例输入卡和已有 `outdta` 结果。点击 `上传输入卡` 可切换到用户算例；点击 `上传 rstplt` 可选择上一张卡片计算得到的 restart 文件。

## rstplt 后处理

在右侧结果面板的 `rstplt 二进制曲线` 区域可以：

- 点击 `读取当前 rstplt` 解析当前作业生成的 `rstplt`。
- 点击 `打开 rstplt` 选择任意 RELAP5 二进制结果文件。
- 按变量名、编号或列号搜索，例如 `p`、`tempf`、`mflowj` 或 `100010000`。
- 勾选最多 8 个变量绘制随时间变化曲线。
- 在下方表格查看时间序列数据预览。

## 验证命令

解析和已有结果验证：

```powershell
node scripts\smoke.mjs
```

`rstplt` 二进制解析验证：

```powershell
.\node_modules\.bin\tsc.cmd -p tsconfig.electron.json
node -e "import('./dist-electron/shared/rstpltParser.js').then(async m => { const fs = await import('node:fs'); const data = m.parseRstplt(fs.readFileSync('../示例卡/rstplt'), '../示例卡/rstplt'); console.log(data.variableCount, data.timeCount); })"
```

`typpwr.i` 端到端运行验证：

```powershell
pnpm test:typpwr
```

如果在受限沙箱中运行端到端测试，可能会因为禁止启动本地 `relap53dcol.exe` 而出现 `spawn EPERM`。请在普通 Windows PowerShell 中运行，或显式允许该本地可执行文件启动。

## 已实现

- 中文界面。
- 自动加载 `typpwr.i` 示例。
- RELAP5 输入卡语法高亮。
- 组件、控制体、连接关系解析。
- React Flow 节点拓扑图。
- 独立作业目录运行 RELAP5。
- `101 inp-chk` 输入检查模式。
- `outdta` 小编辑曲线、大编辑摘要、触发器时间、终止时间和错误解析。
- `rstplt` 二进制文件解析、变量搜索、时间序列表预览和 ECharts 曲线绘制。

## 默认路径发现

程序不硬编码中文目录名，而是按文件特征自动发现：

- `typpwr.i`
- `relap53dcol.exe`
- `outdta`
- `tpfh2o/tpfh2on/tpfd2o`

配置也可以在界面右侧手动修改。
