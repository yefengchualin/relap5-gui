import Editor from "@monaco-editor/react";
import * as echarts from "echarts";
import { FileText, FolderOpen, Play, RefreshCw, RotateCcw, Upload } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  DeckModel,
  DirectoryFile,
  ProjectConfig,
  ResultSummary,
  RstpltDataset,
  RunJob,
  RunOutputEvent,
  StepInputFile
} from "../shared/types";
import { configureRelapLanguage } from "./monacoRelap";
import "./styles.css";

const starterDeck = [
  "= RELAP5 single-case workspace",
  "100 new transnt",
  "102 british british",
  "105 5.0 6.0 100.0",
  "* Load a real .i input card before running."
].join("\n");

const emptyModel: DeckModel = {
  rawText: "",
  cards: [],
  components: [],
  volumes: [],
  junctions: [],
  heatStructures: [],
  editRequests: [],
  trips: [],
  tables: [],
  diagnostics: []
};

const runStatusText: Record<RunJob["status"], string> = {
  queued: "排队",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  timed_out: "超时"
};

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function formatNumber(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return "-";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1.0e5 || abs < 1.0e-3) return value.toExponential(5);
  return value.toPrecision(6);
}

function variableLabel(dataset: RstpltDataset, index: number): string {
  const variable = dataset.variables[index];
  if (!variable) return `var_${index}`;
  return variable.number === null ? `${variable.name} [${variable.index}]` : `${variable.name} ${variable.number}`;
}

function defaultVariables(dataset: RstpltDataset): number[] {
  return dataset.variables
    .filter((variable) => variable.name.toLowerCase() !== "time")
    .slice(0, 5)
    .map((variable) => variable.index);
}

function FileList({ files }: { files: DirectoryFile[] }) {
  if (files.length === 0) return <p className="muted">当前目录暂无文件。</p>;
  return (
    <div className="single-file-list">
      {files.map((file) => (
        <div key={file.path} className="single-file-row">
          <span>{file.isDirectory ? "文件夹" : "文件"}</span>
          <strong title={file.path}>{file.name}</strong>
          <small>{file.isDirectory ? "-" : formatBytes(file.size)}</small>
        </div>
      ))}
    </div>
  );
}

function RstpltChart({ dataset, selected }: { dataset: RstpltDataset | null; selected: number[] }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    if (!dataset || dataset.rows.length === 0 || selected.length === 0) {
      chart.setOption({
        title: { text: "选择 rstplt 变量后显示曲线", left: "center", top: "middle", textStyle: { fontSize: 14 } }
      });
      return () => chart.dispose();
    }

    chart.setOption({
      tooltip: { trigger: "axis" },
      legend: { top: 0, type: "scroll" },
      grid: { top: 44, right: 18, bottom: 42, left: 58 },
      xAxis: { type: "value", name: "time (s)" },
      yAxis: { type: "value" },
      dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 8 }],
      series: selected.map((index) => ({
        name: variableLabel(dataset, index),
        type: "line",
        showSymbol: false,
        data: dataset.rows.map((row) => [row.time, row.values[index]])
      }))
    });

    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [dataset, selected]);

  return <div ref={ref} className="single-rstplt-chart" />;
}

function ConsolePanel({ lines }: { lines: RunOutputEvent[] }) {
  const ref = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);

  return (
    <pre ref={ref} className="cmd-console">
      {lines.length === 0
        ? "等待运行 RELAP5。运行时这里会实时显示 relap5.exe 的 stdout/stderr 和启动命令。\n"
        : lines.map((line) => `[${line.stream}] ${line.text}`).join("")}
    </pre>
  );
}

export default function SingleCaseApp() {
  const [config, setConfig] = useState<ProjectConfig | null>(null);
  const [rawDeck, setRawDeck] = useState(starterDeck);
  const [model, setModel] = useState<DeckModel>(emptyModel);
  const [sourcePath, setSourcePath] = useState<string | undefined>();
  const [restartFile, setRestartFile] = useState<StepInputFile | null>(null);
  const [job, setJob] = useState<RunJob | null>(null);
  const [stagedDirectory, setStagedDirectory] = useState<string | undefined>();
  const [result, setResult] = useState<ResultSummary | null>(null);
  const [rstplt, setRstplt] = useState<RstpltDataset | null>(null);
  const [selectedVariables, setSelectedVariables] = useState<number[]>([]);
  const [variableQuery, setVariableQuery] = useState("");
  const [files, setFiles] = useState<DirectoryFile[]>([]);
  const [consoleLines, setConsoleLines] = useState<RunOutputEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const activeDirectory = job?.workDir ?? stagedDirectory ?? config?.workRoot;
  const mode = restartFile ? "RESTART 瞬态问题" : "NEW 新问题";

  useEffect(() => {
    const unsubscribe = window.relap5.onRunOutput((event) => {
      setConsoleLines((current) => [...current, event].slice(-2000));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    window.relap5.loadConfig().then(async (loaded) => {
      setConfig(loaded);
      const sample = await window.relap5.loadSample();
      if (sample) {
        setRawDeck(sample.rawText);
        setSourcePath(sample.path);
        setModel(sample.model);
        setResult(sample.result);
        const staged = await window.relap5.stageSingleInput(sample.rawText, loaded);
        setStagedDirectory(staged.workDir);
        setFiles(await window.relap5.listDirectory(staged.workDir));
      } else {
        setModel(await window.relap5.parseDeck(starterDeck));
        setFiles(await window.relap5.listDirectory(loaded.workRoot));
      }
    });
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      window.relap5.parseDeck(rawDeck).then(setModel).catch(() => setModel(emptyModel));
    }, 200);
    return () => window.clearTimeout(handle);
  }, [rawDeck]);

  const filteredVariables = useMemo(() => {
    if (!rstplt) return [];
    const needle = variableQuery.trim().toLowerCase();
    return rstplt.variables
      .filter((variable) => {
        if (!needle) return true;
        return `${variable.name} ${variable.number ?? ""} ${variable.index}`.toLowerCase().includes(needle);
      })
      .slice(0, 320);
  }, [rstplt, variableQuery]);

  const refreshFiles = async (path = activeDirectory) => {
    setFiles(await window.relap5.listDirectory(path));
  };

  const stageInput = async (deckText: string, nextConfig = config, restartPath = restartFile?.path) => {
    if (!nextConfig) return;
    const staged = await window.relap5.stageSingleInput(deckText, nextConfig, restartPath);
    setStagedDirectory(staged.workDir);
    setFiles(await window.relap5.listDirectory(staged.workDir));
  };

  const loadRstpltFromPath = async (path: string) => {
    const parsed = await window.relap5.parseRstpltFile(path);
    setRstplt(parsed);
    setSelectedVariables(defaultVariables(parsed));
  };

  const openDeck = async () => {
    const opened = await window.relap5.openDeck();
    if (!opened) return;
    setRawDeck(opened.rawText);
    setSourcePath(opened.path);
    setModel(opened.model);
    setResult(null);
    setJob(null);
    await stageInput(opened.rawText);
    setMessage("输入卡已载入，并已在单算例目录中写为 indta。");
  };

  const loadSample = async () => {
    const sample = await window.relap5.loadSample();
    if (!sample) return;
    setRawDeck(sample.rawText);
    setSourcePath(sample.path);
    setModel(sample.model);
    setResult(sample.result);
    setJob(null);
    await stageInput(sample.rawText);
    setMessage("已载入 typpwr 示例输入卡。");
  };

  const selectRestart = async () => {
    const selected = await window.relap5.selectRestartRstplt();
    if (!selected) return;
    setRestartFile(selected);
    await stageInput(rawDeck, config, selected.path);
    setMessage("已选择 restart rstplt，并已在单算例目录中写为 rstplt。");
    try {
      await loadRstpltFromPath(selected.path);
    } catch (error) {
      setMessage(`restart 文件已选择，但当前解析失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const openAnyRstplt = async () => {
    const opened = await window.relap5.openRstplt();
    if (!opened) return;
    setRstplt(opened);
    setSelectedVariables(defaultVariables(opened));
  };

  const run = async (inputCheckOnly: boolean) => {
    if (!config) return;
    setBusy(true);
    setMessage(null);
    setConsoleLines([]);
    try {
      const response = await window.relap5.runJob({
        rawDeck,
        sourcePath,
        restartRstpltPath: restartFile?.path,
        config,
        inputCheckOnly,
        timeoutMs: 900_000
      });
      setJob(response.job);
      setResult(response.result);
      await refreshFiles(response.job.workDir);
      if (response.job.artifacts.rstplt) {
        await loadRstpltFromPath(response.job.artifacts.rstplt);
      }
      setMessage(`运行结束：${runStatusText[response.job.status]}，目录 ${response.job.workDir}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleVariable = (index: number) => {
    setSelectedVariables((current) =>
      current.includes(index) ? current.filter((item) => item !== index) : [...current, index].slice(-8)
    );
  };

  return (
    <div className="single-case-app">
      <header className="toolbar">
        <div>
          <h1>RELAP5 单算例图形界面</h1>
          <span className="path">{mode} / {sourcePath ?? "未载入输入卡"}</span>
        </div>
        <button onClick={loadSample} disabled={busy}>
          <RotateCcw size={16} /> 示例
        </button>
        <button onClick={openDeck} disabled={busy}>
          <FileText size={16} /> 上传 .i 输入卡
        </button>
        <button onClick={selectRestart} disabled={busy}>
          <Upload size={16} /> 上传 rstplt
        </button>
        <button onClick={() => run(true)} disabled={busy || !config}>
          检查输入
        </button>
        <button className="primary" onClick={() => run(false)} disabled={busy || !config}>
          <Play size={16} /> 运行 RELAP5
        </button>
        <button disabled={!activeDirectory} onClick={() => activeDirectory && window.relap5.openPath(activeDirectory)}>
          <FolderOpen size={16} /> 打开目录
        </button>
      </header>

      <main className="single-layout">
        <aside className="single-sidebar">
          <section>
            <h2>项目</h2>
            <div className="case-mode">{mode}</div>
            <p className="muted">RELAP5 当前目录规则：输入卡固定为 indta，输出为 outdta 和 rstplt。</p>
          </section>
          <section>
            <h2>运行配置</h2>
            <label>
              relap5.exe
              <input value={config?.exePath ?? ""} onChange={(event) => config && setConfig({ ...config, exePath: event.target.value })} />
            </label>
            <label>
              物性文件目录
              <input value={config?.thermoDir ?? ""} onChange={(event) => config && setConfig({ ...config, thermoDir: event.target.value })} />
            </label>
            <label>
              项目输出根目录
              <input value={config?.workRoot ?? ""} onChange={(event) => config && setConfig({ ...config, workRoot: event.target.value })} />
            </label>
            <button disabled={!config} onClick={() => config && window.relap5.saveConfig(config).then(setConfig)}>
              保存配置
            </button>
          </section>
          <section>
            <h2>输入文件</h2>
            <p><strong>indta 来源：</strong>{sourcePath ?? "未选择"}</p>
            <p><strong>restart rstplt：</strong>{restartFile?.path ?? "未选择"}</p>
          </section>
          <section>
            <div className="section-title-row">
              <h2>目录文件</h2>
              <button onClick={() => refreshFiles()}><RefreshCw size={14} /></button>
            </div>
            <p className="muted">{activeDirectory ?? "未设置目录"}</p>
            <FileList files={files} />
          </section>
        </aside>

        <section className="single-editor">
          <div className="pane-title">
            <strong>输入卡 indta</strong>
            <span>{model.cards.filter((card) => card.cardNo !== null).length} 张数据卡</span>
          </div>
          <Editor
            height="100%"
            language="relap5"
            theme="relap5-light"
            beforeMount={configureRelapLanguage}
            value={rawDeck}
            onChange={(value) => setRawDeck(value ?? "")}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              lineNumbers: "on",
              wordWrap: "off",
              scrollBeyondLastLine: false
            }}
          />
        </section>

        <aside className="single-results">
          <section className="result-summary">
            <div>
              <span className="metric-label">运行状态</span>
              <strong>{job ? runStatusText[job.status] : "未运行"}</strong>
            </div>
            <div>
              <span className="metric-label">最终时间</span>
              <strong>{result?.finalTime ?? "-"}</strong>
            </div>
            <div>
              <span className="metric-label">错误数</span>
              <strong>{result?.errors.length ?? 0}</strong>
            </div>
          </section>
          {message ? <p className={message.includes("失败") || message.includes("错误") ? "notice warn" : "notice"}>{message}</p> : null}
          <section>
            <div className="section-title-row">
              <h2>rstplt 变量</h2>
              <button onClick={openAnyRstplt}>打开 rstplt</button>
            </div>
            {rstplt ? (
              <>
                <div className="rstplt-meta">
                  <span>{rstplt.variableCount} 个变量</span>
                  <span>{rstplt.timeCount} 个时间点</span>
                </div>
                <input
                  className="rstplt-search"
                  value={variableQuery}
                  onChange={(event) => setVariableQuery(event.target.value)}
                  placeholder="搜索变量英文、编号或列号"
                />
                <div className="single-variable-table">
                  {filteredVariables.map((variable) => (
                    <label key={variable.key} className={selectedVariables.includes(variable.index) ? "selected" : ""}>
                      <input
                        type="checkbox"
                        checked={selectedVariables.includes(variable.index)}
                        onChange={() => toggleVariable(variable.index)}
                      />
                      <span>{variable.name}</span>
                      <strong>{variable.number ?? "-"}</strong>
                    </label>
                  ))}
                </div>
              </>
            ) : (
              <p className="muted">运行后自动解析生成的 rstplt，也可以手动打开已有 rstplt。</p>
            )}
          </section>
          <section>
            <h2>曲线</h2>
            <RstpltChart dataset={rstplt} selected={selectedVariables} />
          </section>
          {rstplt && selectedVariables.length > 0 ? (
            <section>
              <h2>数据预览</h2>
              <div className="scroll-table single-preview-table">
                <table>
                  <thead>
                    <tr>
                      <th>time</th>
                      {selectedVariables.slice(0, 6).map((index) => (
                        <th key={index}>{variableLabel(rstplt, index)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rstplt.rows.slice(0, 160).map((row, rowIndex) => (
                      <tr key={`${row.time}-${rowIndex}`}>
                        <td>{formatNumber(row.time)}</td>
                        {selectedVariables.slice(0, 6).map((index) => (
                          <td key={index}>{formatNumber(row.values[index])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </aside>
      </main>

      <footer className="single-console">
        <div className="pane-title">
          <strong>CMD 实时输出</strong>
          <span>{job?.artifacts.stdout ?? "stdout/stderr 会同步保存到运行目录"}</span>
        </div>
        <ConsolePanel lines={consoleLines} />
      </footer>
    </div>
  );
}
