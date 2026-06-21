import Editor from "@monaco-editor/react";
import * as echarts from "echarts";
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  FolderOpen,
  ImagePlus,
  Play,
  Plus,
  RefreshCw,
  Upload,
  X
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  DeckModel,
  DirectoryFile,
  ProjectConfig,
  ResultSummary,
  RstpltDataset,
  RstpltVariable,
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
  "* Load a real input card before running."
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

interface ProjectNode {
  name: string;
  path: string;
  tasks: DirectoryFile[];
}

interface PlotCanvas {
  id: string;
  title: string;
  variableIndices: number[];
}

type ResizeTarget = "left" | "right" | "console" | null;

function joinPath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .map((part, index) => (index === 0 ? part.replace(/[\\\/]+$/g, "") : part.replace(/^[\\\/]+|[\\\/]+$/g, "")))
    .join("\\");
}

function dirName(path: string): string {
  const normalized = path.replace(/\//g, "\\");
  return normalized.slice(0, normalized.lastIndexOf("\\"));
}

function safeFolderName(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 80);
}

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

function variableLabel(variable: RstpltVariable): string {
  return variable.number === null ? `${variable.name} [${variable.index}]` : `${variable.name} ${variable.number}`;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportRstpltCsv(dataset: RstpltDataset | null, indices: number[], filename: string): boolean {
  if (!dataset || indices.length === 0) return false;
  const validIndices = indices.filter((index) => dataset.variables[index]);
  if (validIndices.length === 0) return false;
  const header = ["time", ...validIndices.map((index) => variableLabel(dataset.variables[index]))];
  const lines = [
    header.map(csvCell).join(","),
    ...dataset.rows.map((row) => [row.time, ...validIndices.map((index) => row.values[index] ?? "")].map(csvCell).join(","))
  ];
  const blob = new Blob([`\ufeff${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeFolderName(filename) || "relap5-rstplt"}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function uniqueVariableNames(dataset: RstpltDataset | null): string[] {
  if (!dataset) return [];
  return [...new Set(dataset.variables.filter((item) => item.name.toLowerCase() !== "time").map((item) => item.name))];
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

function ChartCanvas({
  canvas,
  dataset,
  onRemove,
  onExportCsv
}: {
  canvas: PlotCanvas;
  dataset: RstpltDataset | null;
  onRemove: (id: string) => void;
  onExportCsv: (canvas: PlotCanvas) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const element = ref.current;
    const chart = echarts.init(element);
    chartRef.current = chart;
    if (!dataset || dataset.rows.length === 0 || canvas.variableIndices.length === 0) {
      chart.setOption({
        title: { text: "选择变量英文和控制体编号后显示曲线", left: "center", top: "middle", textStyle: { fontSize: 14 } }
      });
    } else {
      chart.setOption({
        animation: false,
        tooltip: { trigger: "axis" },
        legend: { top: 0, type: "scroll" },
        grid: { top: 44, right: 18, bottom: 42, left: 58 },
        xAxis: { type: "value", name: "time (s)" },
        yAxis: { type: "value" },
        dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 8 }],
        series: canvas.variableIndices.map((index) => {
          const variable = dataset.variables[index];
          return {
            name: variable ? variableLabel(variable) : `var_${index}`,
            type: "line",
            showSymbol: false,
            data: dataset.rows.map((row) => [row.time, row.values[index]])
          };
        })
      });
    }

    const resize = () => chart.resize();
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(resize);
    });
    observer.observe(element);
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      chartRef.current = null;
      chart.dispose();
    };
  }, [dataset, canvas]);

  const savePng = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const url = chart.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#ffffff" });
    const link = document.createElement("a");
    link.href = url;
    link.download = `${canvas.title || "relap5-plot"}.png`;
    link.click();
  };

  return (
    <div className="plot-canvas">
      <div className="plot-canvas-title">
        <strong>{canvas.title}</strong>
        <div>
          <button onClick={() => onExportCsv(canvas)}>
            <Download size={14} /> CSV
          </button>
          <button onClick={savePng}>
            <Download size={14} /> PNG
          </button>
          <button onClick={() => onRemove(canvas.id)}>
            <X size={14} />
          </button>
        </div>
      </div>
      <div ref={ref} className="single-rstplt-chart" />
    </div>
  );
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

export default function SingleCaseWorkspace() {
  const [config, setConfig] = useState<ProjectConfig | null>(null);
  const [projects, setProjects] = useState<ProjectNode[]>([]);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [selectedProjectPath, setSelectedProjectPath] = useState<string | undefined>();
  const [selectedTaskPath, setSelectedTaskPath] = useState<string | undefined>();
  const [rawDeck, setRawDeck] = useState(starterDeck);
  const [model, setModel] = useState<DeckModel>(emptyModel);
  const [sourcePath, setSourcePath] = useState<string | undefined>();
  const [restartFile, setRestartFile] = useState<StepInputFile | null>(null);
  const [job, setJob] = useState<RunJob | null>(null);
  const [result, setResult] = useState<ResultSummary | null>(null);
  const [rstplt, setRstplt] = useState<RstpltDataset | null>(null);
  const [selectedVariableName, setSelectedVariableName] = useState<string>("");
  const [selectedVariables, setSelectedVariables] = useState<number[]>([]);
  const [plotCanvases, setPlotCanvases] = useState<PlotCanvas[]>([]);
  const [files, setFiles] = useState<DirectoryFile[]>([]);
  const [consoleLines, setConsoleLines] = useState<RunOutputEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [createKind, setCreateKind] = useState<"project" | "task" | null>(null);
  const [createName, setCreateName] = useState("");
  const [leftWidth, setLeftWidth] = useState(320);
  const [rightWidth, setRightWidth] = useState(520);
  const [consoleHeight, setConsoleHeight] = useState(230);
  const [resizing, setResizing] = useState<ResizeTarget>(null);

  const mode = restartFile ? "RESTART 瞬态问题" : "NEW 新问题";
  const activeDirectory = job?.workDir ?? selectedTaskPath ?? config?.workRoot;
  const variableNames = useMemo(() => uniqueVariableNames(rstplt), [rstplt]);
  const availableNumbers = useMemo(
    () => rstplt?.variables.filter((variable) => variable.name === selectedVariableName) ?? [],
    [rstplt, selectedVariableName]
  );
  const selectedVariableObjects = useMemo(
    () => selectedVariables.map((index) => rstplt?.variables[index]).filter(Boolean) as RstpltVariable[],
    [rstplt, selectedVariables]
  );

  useEffect(() => {
    const unsubscribe = window.relap5.onRunOutput((event) => {
      setConsoleLines((current) => [...current, event].slice(-2000));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (event: PointerEvent) => {
      const minCenter = 300;
      const handleWidth = 12;
      if (resizing === "left") {
        const maxLeft = Math.max(240, window.innerWidth - rightWidth - minCenter - handleWidth);
        setLeftWidth(Math.min(maxLeft, Math.max(220, event.clientX)));
      }
      if (resizing === "right") {
        const maxRight = Math.max(320, window.innerWidth - leftWidth - minCenter - handleWidth);
        setRightWidth(Math.min(maxRight, Math.max(320, window.innerWidth - event.clientX)));
      }
      if (resizing === "console") setConsoleHeight(Math.min(420, Math.max(150, window.innerHeight - event.clientY)));
    };
    const onUp = () => setResizing(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [resizing]);

  useEffect(() => {
    const clampWidths = () => {
      const minCenter = 300;
      const handleWidth = 12;
      setLeftWidth((currentLeft) => {
        const maxLeft = Math.max(220, window.innerWidth - rightWidth - minCenter - handleWidth);
        return Math.min(maxLeft, Math.max(220, currentLeft));
      });
      setRightWidth((currentRight) => {
        const maxRight = Math.max(320, window.innerWidth - leftWidth - minCenter - handleWidth);
        return Math.min(maxRight, Math.max(320, currentRight));
      });
    };
    window.addEventListener("resize", clampWidths);
    clampWidths();
    return () => window.removeEventListener("resize", clampWidths);
  }, [leftWidth, rightWidth]);

  const parseRstpltPath = async (path: string) => {
    const parsed = await window.relap5.parseRstpltFile(path);
    setRstplt(parsed);
    const names = uniqueVariableNames(parsed);
    setSelectedVariableName(names[0] ?? "");
    setSelectedVariables([]);
    setPlotCanvases([]);
    return parsed;
  };

  const tryLoadRstpltFromDirectory = async (directory: string | undefined): Promise<boolean> => {
    if (!directory) return false;
    const listed = await window.relap5.listDirectory(directory);
    const direct = listed.find((file) => !file.isDirectory && file.name.toLowerCase() === "rstplt");
    if (direct) {
      await parseRstpltPath(direct.path);
      return true;
    }

    const childDirs = listed
      .filter((file) => file.isDirectory)
      .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());
    for (const child of childDirs) {
      const childFiles = await window.relap5.listDirectory(child.path);
      const rstpltFile = childFiles.find((file) => !file.isDirectory && file.name.toLowerCase() === "rstplt");
      if (rstpltFile) {
        await parseRstpltPath(rstpltFile.path);
        return true;
      }
    }
    setRstplt(null);
    setSelectedVariableName("");
    setSelectedVariables([]);
    setPlotCanvases([]);
    return false;
  };

  const loadTask = async (taskPath: string) => {
    setSelectedTaskPath(taskPath);
    setJob(null);
    const taskFiles = await window.relap5.listDirectory(taskPath);
    setFiles(taskFiles);
    const indta = taskFiles.find((file) => !file.isDirectory && file.name.toLowerCase() === "indta");
    if (indta) {
      const opened = await window.relap5.openDeckPath(indta.path);
      setRawDeck(opened.rawText);
      setSourcePath(opened.path);
      setModel(opened.model);
    }
    await tryLoadRstpltFromDirectory(taskPath);
  };

  const loadProjectTree = async (loadedConfig: ProjectConfig, preferredTaskPath?: string) => {
    const projectsRoot = joinPath(loadedConfig.workRoot, "projects");
    let rootEntries = await window.relap5.ensureDirectory(projectsRoot);
    if (!rootEntries.some((entry) => entry.isDirectory)) {
      await window.relap5.ensureDirectory(joinPath(projectsRoot, "Project-1", "Case-1"));
      rootEntries = await window.relap5.listDirectory(projectsRoot);
    }

    const nextProjects: ProjectNode[] = [];
    for (const project of rootEntries.filter((entry) => entry.isDirectory)) {
      let taskEntries = await window.relap5.ensureDirectory(project.path);
      if (!taskEntries.some((entry) => entry.isDirectory)) {
        await window.relap5.ensureDirectory(joinPath(project.path, "Case-1"));
        taskEntries = await window.relap5.listDirectory(project.path);
      }
      nextProjects.push({ name: project.name, path: project.path, tasks: taskEntries.filter((entry) => entry.isDirectory) });
    }

    setProjects(nextProjects);
    setExpandedProjects(new Set(nextProjects.map((project) => project.path)));
    const selected =
      nextProjects.flatMap((project) => project.tasks).find((task) => task.path === preferredTaskPath) ??
      nextProjects[0]?.tasks[0];
    if (selected) {
      const parent = nextProjects.find((project) => project.tasks.some((task) => task.path === selected.path));
      setSelectedProjectPath(parent?.path);
      await loadTask(selected.path);
    }
    return selected?.path;
  };

  const stageInput = async (deckText: string, nextConfig = config, restartPath = restartFile?.path, taskPath = selectedTaskPath) => {
    if (!nextConfig || !taskPath) return;
    await window.relap5.stageSingleInput(deckText, nextConfig, restartPath, taskPath);
    setFiles(await window.relap5.listDirectory(taskPath));
  };

  useEffect(() => {
    window.relap5.loadConfig().then(async (loaded) => {
      setConfig(loaded);
      const taskPath = await loadProjectTree(loaded);
      const taskFiles = taskPath ? await window.relap5.listDirectory(taskPath) : [];
      const hasIndta = taskFiles.some((file) => !file.isDirectory && file.name.toLowerCase() === "indta");
      if (!hasIndta) {
        const sample = await window.relap5.loadSample();
        if (sample) {
          setRawDeck(sample.rawText);
          setSourcePath(sample.path);
          setModel(sample.model);
          setResult(sample.result);
          await stageInput(sample.rawText, loaded, undefined, taskPath);
          const loadedTaskRstplt = await tryLoadRstpltFromDirectory(taskPath);
          if (!loadedTaskRstplt) await tryLoadRstpltFromDirectory(dirName(sample.path));
        } else {
          setModel(await window.relap5.parseDeck(starterDeck));
        }
      }
    });
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      window.relap5.parseDeck(rawDeck).then(setModel).catch(() => setModel(emptyModel));
    }, 200);
    return () => window.clearTimeout(handle);
  }, [rawDeck]);

  const openDeck = async () => {
    const opened = await window.relap5.openDeck();
    if (!opened) return;
    setRawDeck(opened.rawText);
    setSourcePath(opened.path);
    setModel(opened.model);
    setResult(null);
    setJob(null);
    await stageInput(opened.rawText);
    setMessage("输入卡已载入，并已在当前任务目录中写为 indta。");
  };

  const selectRestart = async () => {
    const selected = await window.relap5.selectRestartRstplt();
    if (!selected) return;
    setRestartFile(selected);
    await stageInput(rawDeck, config, selected.path);
    setMessage("已选择 restart rstplt，并已在当前任务目录中写为 rstplt。");
    try {
      await parseRstpltPath(selected.path);
    } catch (error) {
      setMessage(`restart 文件已选择，但当前解析失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const createProject = async (requestedName: string) => {
    if (!config) return;
    const name = safeFolderName(requestedName || `Project-${projects.length + 1}`);
    if (!name) return;
    const taskPath = joinPath(config.workRoot, "projects", name, "Case-1");
    await window.relap5.ensureDirectory(taskPath);
    setCreateKind(null);
    setCreateName("");
    await loadProjectTree(config, taskPath);
  };

  const createTask = async (requestedName: string) => {
    if (!config || !selectedProjectPath) return;
    const project = projects.find((item) => item.path === selectedProjectPath);
    const name = safeFolderName(requestedName || `Case-${(project?.tasks.length ?? 0) + 1}`);
    if (!name) return;
    const taskPath = joinPath(selectedProjectPath, name);
    await window.relap5.ensureDirectory(taskPath);
    setCreateKind(null);
    setCreateName("");
    await loadProjectTree(config, taskPath);
  };

  const beginCreate = (kind: "project" | "task") => {
    const project = projects.find((item) => item.path === selectedProjectPath);
    setCreateKind(kind);
    setCreateName(kind === "project" ? `Project-${projects.length + 1}` : `Case-${(project?.tasks.length ?? 0) + 1}`);
  };

  const submitCreate = async () => {
    if (createKind === "project") await createProject(createName);
    if (createKind === "task") await createTask(createName);
  };

  const refreshFiles = async () => {
    if (!activeDirectory) return;
    setFiles(await window.relap5.listDirectory(activeDirectory));
    await tryLoadRstpltFromDirectory(activeDirectory);
  };

  const run = async (inputCheckOnly: boolean) => {
    if (!config || !selectedTaskPath) return;
    setBusy(true);
    setMessage(null);
    setConsoleLines([]);
    try {
      await stageInput(rawDeck, config, restartFile?.path, selectedTaskPath);
      const response = await window.relap5.runJob({
        rawDeck,
        sourcePath,
        restartRstpltPath: restartFile?.path,
        config: { ...config, workRoot: selectedTaskPath },
        inputCheckOnly,
        timeoutMs: 900_000
      });
      setJob(response.job);
      setResult(response.result);
      setFiles(await window.relap5.listDirectory(response.job.workDir));
      if (response.job.artifacts.rstplt) await parseRstpltPath(response.job.artifacts.rstplt);
      setMessage(`运行结束：${runStatusText[response.job.status]}，目录 ${response.job.workDir}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleVariable = (index: number) => {
    setSelectedVariables((current) =>
      current.includes(index) ? current.filter((item) => item !== index) : [...current, index].slice(-10)
    );
  };

  const createPlotCanvas = () => {
    if (!rstplt || selectedVariables.length === 0) {
      setMessage("请先选择变量英文和控制体编号，再新建画布。");
      return;
    }
    const labels = selectedVariables
      .map((index) => rstplt.variables[index])
      .filter(Boolean)
      .map((variable) => variableLabel(variable as RstpltVariable));
    const title = labels.length <= 2 ? labels.join(", ") : `${labels[0]} 等 ${labels.length} 条曲线`;
    setPlotCanvases((current) => [
      ...current,
      {
        id: `${Date.now()}-${current.length}`,
        title: title || `画布 ${current.length + 1}`,
        variableIndices: [...selectedVariables]
      }
    ]);
  };

  const removePlotCanvas = (id: string) => {
    setPlotCanvases((current) => current.filter((canvas) => canvas.id !== id));
  };

  const exportSelectedCsv = () => {
    if (!exportRstpltCsv(rstplt, selectedVariables, selectedVariableName || "relap5-selection")) {
      setMessage("请先选择至少一个变量编号，再导出 CSV。");
    }
  };

  const exportCanvasCsv = (canvas: PlotCanvas) => {
    if (!exportRstpltCsv(rstplt, canvas.variableIndices, canvas.title)) {
      setMessage("当前画布没有可导出的曲线数据。");
    }
  };

  return (
    <div
      className={`single-case-app ${resizing ? "is-resizing" : ""}`}
      style={{
        gridTemplateRows: `64px minmax(0, 1fr) 6px ${consoleHeight}px`
      }}
    >
      <header className="toolbar">
        <div>
          <h1>RELAP5 单算例图形界面</h1>
          <span className="path">
            {mode} / {selectedTaskPath ?? "未选择任务"} / {sourcePath ?? "未载入输入卡"}
          </span>
        </div>
        <button onClick={openDeck} disabled={busy || !selectedTaskPath}>
          <FileText size={16} /> 上传输入卡
        </button>
        <button onClick={selectRestart} disabled={busy || !selectedTaskPath}>
          <Upload size={16} /> 上传 rstplt
        </button>
        <button onClick={() => run(true)} disabled={busy || !config || !selectedTaskPath}>
          检查输入
        </button>
        <button className="primary" onClick={() => run(false)} disabled={busy || !config || !selectedTaskPath}>
          <Play size={16} /> 运行 RELAP5
        </button>
        <button disabled={!activeDirectory} onClick={() => activeDirectory && window.relap5.openPath(activeDirectory)}>
          <FolderOpen size={16} /> 打开目录
        </button>
      </header>

      <main
        className="single-layout resizable"
        style={{ gridTemplateColumns: `${leftWidth}px 6px minmax(0, 1fr) 6px ${rightWidth}px` }}
      >
        <aside className="single-sidebar">
          <section>
            <div className="section-title-row">
              <h2>项目</h2>
              <button onClick={() => beginCreate("project")} disabled={!config}>
                <Plus size={14} /> 项目
              </button>
            </div>
            <div className="project-tree">
              {projects.map((project) => {
                const expanded = expandedProjects.has(project.path);
                return (
                  <div key={project.path}>
                    <button
                      className={`tree-row project ${selectedProjectPath === project.path ? "active" : ""}`}
                      onClick={() => {
                        setSelectedProjectPath(project.path);
                        setExpandedProjects((current) => {
                          const next = new Set(current);
                          next.has(project.path) ? next.delete(project.path) : next.add(project.path);
                          return next;
                        });
                      }}
                    >
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <Folder size={15} />
                      <span>{project.name}</span>
                    </button>
                    {expanded
                      ? project.tasks.map((task) => (
                          <button
                            key={task.path}
                            className={`tree-row task ${selectedTaskPath === task.path ? "active" : ""}`}
                            onClick={() => {
                              setSelectedProjectPath(project.path);
                              loadTask(task.path);
                            }}
                          >
                            <FileText size={14} />
                            <span>{task.name}</span>
                          </button>
                        ))
                      : null}
                  </div>
                );
              })}
            </div>
            {createKind ? (
              <div className="create-panel">
                <input
                  value={createName}
                  onChange={(event) => setCreateName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") submitCreate();
                    if (event.key === "Escape") setCreateKind(null);
                  }}
                  autoFocus
                />
                <button onClick={submitCreate}>确定</button>
                <button onClick={() => setCreateKind(null)}>取消</button>
              </div>
            ) : null}
            <button className="full-button" onClick={() => beginCreate("task")} disabled={!selectedProjectPath}>
              <Plus size={14} /> 新建任务
            </button>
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
            <h2>当前任务</h2>
            <div className="case-mode">{mode}</div>
            <p>
              <strong>indta 来源：</strong>
              {sourcePath ?? "未选择"}
            </p>
            <p>
              <strong>restart rstplt：</strong>
              {restartFile?.path ?? "未选择"}
            </p>
          </section>

          <section>
            <div className="section-title-row">
              <h2>目录文件</h2>
              <button onClick={refreshFiles}>
                <RefreshCw size={14} />
              </button>
            </div>
            <p className="muted">{activeDirectory ?? "未设置目录"}</p>
            <FileList files={files} />
          </section>
        </aside>

        <div className="resize-handle vertical" onPointerDown={() => setResizing("left")} />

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

        <div className="resize-handle vertical" onPointerDown={() => setResizing("right")} />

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
              <button onClick={() => activeDirectory && tryLoadRstpltFromDirectory(activeDirectory)}>重新加载</button>
            </div>
            {rstplt ? (
              <>
                <div className="rstplt-meta">
                  <span>{rstplt.variableCount} 个变量</span>
                  <span>{rstplt.timeCount} 个时间点</span>
                </div>
                <div className="variable-picker">
                  <div className="variable-name-list">
                    {variableNames.map((name) => (
                      <button
                        key={name}
                        className={selectedVariableName === name ? "active" : ""}
                        onClick={() => setSelectedVariableName(name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="variable-number-list">
                    {availableNumbers.length === 0 ? <p className="muted">先选择变量英文。</p> : null}
                    {availableNumbers.map((variable) => (
                      <label key={variable.key} className={selectedVariables.includes(variable.index) ? "selected" : ""}>
                        <input
                          type="checkbox"
                          checked={selectedVariables.includes(variable.index)}
                          onChange={() => toggleVariable(variable.index)}
                        />
                        <span>{variable.number ?? `列 ${variable.index}`}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="selected-series">
                  <strong>当前选择：</strong>
                  {selectedVariableObjects.length === 0 ? <span className="muted">暂无</span> : null}
                  {selectedVariableObjects.map((variable) => (
                    <button key={variable.key} onClick={() => toggleVariable(variable.index)}>
                      {variableLabel(variable)} <X size={12} />
                    </button>
                  ))}
                  {selectedVariableObjects.length > 0 ? <button onClick={() => setSelectedVariables([])}>清空</button> : null}
                  <button onClick={exportSelectedCsv} disabled={selectedVariables.length === 0}>
                    <Download size={14} /> 导出 CSV
                  </button>
                  <button className="primary mini-primary" onClick={createPlotCanvas} disabled={selectedVariables.length === 0}>
                    <ImagePlus size={14} /> 新建画布
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">已默认尝试加载当前任务目录下的 rstplt；如果没有找到，请先运行或上传 rstplt。</p>
            )}
          </section>

          <section>
            <div className="section-title-row">
              <h2>画布</h2>
              <span className="muted">{plotCanvases.length} 张图</span>
            </div>
            {plotCanvases.length === 0 ? (
              <p className="muted">选择变量和控制体编号后，点击“新建画布”生成曲线图。</p>
            ) : (
              <div className="plot-canvas-list">
                {plotCanvases.map((canvas) => (
                  <ChartCanvas
                    key={canvas.id}
                    canvas={canvas}
                    dataset={rstplt}
                    onRemove={removePlotCanvas}
                    onExportCsv={exportCanvasCsv}
                  />
                ))}
              </div>
            )}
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
                        <th key={index}>{rstplt.variables[index] ? variableLabel(rstplt.variables[index]) : `var_${index}`}</th>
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

      <div className="resize-handle horizontal" onPointerDown={() => setResizing("console")} />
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
