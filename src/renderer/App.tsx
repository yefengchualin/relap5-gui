import Editor from "@monaco-editor/react";
import * as echarts from "echarts";
import { FileText, FolderOpen, Play, RotateCcw, Save, SearchCheck } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactFlow, { Background, Controls, MarkerType, MiniMap, type Edge, type Node } from "reactflow";
import "reactflow/dist/style.css";
import type { DeckModel, ProjectConfig, ResultSummary, RunJob } from "../shared/types";
import { configureRelapLanguage } from "./monacoRelap";
import "./styles.css";

const emptyDeck = [
  "=typical pwr model -- 4 inch cold leg break 36.05 check case",
  "100 new transnt",
  "102 british british",
  "105 5.0 6.0 100.0",
  "* 正在等待载入真实 RELAP5 输入卡。"
].join("\n");

const statusText: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  timed_out: "超时"
};

const supportText: Record<string, string> = {
  supported: "已支持",
  partially_supported: "部分支持",
  unsupported: "未结构化",
  unknown: "未知"
};

const defaultModel: DeckModel = {
  rawText: emptyDeck,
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

function Chart({ result }: { result: ResultSummary | null }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    const series = result?.minorEditSeries[0];
    if (!series || series.rows.length === 0) {
      chart.setOption({
        title: { text: "暂无小编辑曲线数据", left: "center", top: "middle", textStyle: { fontSize: 14 } }
      });
      return () => chart.dispose();
    }

    const keys = Object.keys(series.rows[0].values).slice(0, 6);
    chart.setOption({
      tooltip: { trigger: "axis" },
      legend: { top: 0, type: "scroll" },
      grid: { top: 42, right: 18, bottom: 30, left: 52 },
      xAxis: { type: "value", name: "时间 (s)" },
      yAxis: { type: "value" },
      series: keys.map((key) => ({
        name: key,
        type: "line",
        showSymbol: false,
        data: series.rows.map((row) => [row.time, row.values[key]])
      }))
    });
    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [result]);

  return <div ref={ref} className="chart" />;
}

function TopologyView({ model, onSelectLine }: { model: DeckModel; onSelectLine: (line: number) => void }) {
  const nodes: Node[] = useMemo(() => {
    if (model.volumes.length === 0) {
      return model.components.slice(0, 120).map((component, index) => ({
        id: `c-${component.id}`,
        position: { x: (index % 10) * 150, y: Math.floor(index / 10) * 88 },
        data: { label: `${component.id} ${component.name}\n${component.type}` },
        className: `node node-${component.supportLevel}`
      }));
    }

    return model.volumes.slice(0, 500).map((volume, index) => {
      const component = model.components.find((item) => item.id === volume.componentId);
      return {
        id: String(volume.id),
        position: { x: (index % 14) * 120, y: Math.floor(index / 14) * 86 },
        data: { label: `${volume.label}\n${component?.type ?? "volume"}` },
        className: `node ${volume.source === "inferred" ? "node-inferred" : "node-supported"}`
      };
    });
  }, [model]);

  const edges: Edge[] = useMemo(
    () =>
      model.junctions
        .filter((edge) => edge.fromVolume !== null && edge.toVolume !== null)
        .slice(0, 800)
        .map((edge) => ({
          id: edge.id,
          source: String(edge.fromVolume),
          target: String(edge.toVolume),
          label: String(edge.cardNo),
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { lineNo: edge.lineNo }
        })),
    [model]
  );

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      fitView
      onNodeClick={(_, node) => {
        const id = Number(String(node.id).replace(/^c-/, ""));
        const component = model.components.find((item) => item.id === id || item.volumeIds.includes(id));
        if (component) onSelectLine(component.lineNo);
      }}
      onEdgeClick={(_, edge) => {
        const lineNo = edge.data?.lineNo;
        if (typeof lineNo === "number") onSelectLine(lineNo);
      }}
    >
      <MiniMap pannable zoomable />
      <Controls />
      <Background />
    </ReactFlow>
  );
}

function ComponentPanel({ model }: { model: DeckModel }) {
  return (
    <div className="panel-list">
      {model.components.slice(0, 80).map((component) => (
        <div key={component.id} className="component-row">
          <div>
            <strong>{component.id}</strong> {component.name}
            <span className="muted"> {component.type}</span>
          </div>
          <div className="chips">
            <span>{component.volumeIds.length} 控制体</span>
            <span>{component.junctionIds.length} 连接</span>
            <span>{supportText[component.supportLevel]}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function ResultsPanel({ result, job }: { result: ResultSummary | null; job: RunJob | null }) {
  return (
    <div className="results">
      <div className="metric-row">
        <div>
          <span className="metric-label">运行状态</span>
          <strong>{job?.status ? statusText[job.status] : "未运行"}</strong>
        </div>
        <div>
          <span className="metric-label">终止时间(s)</span>
          <strong>{result?.finalTime ?? "-"}</strong>
        </div>
        <div>
          <span className="metric-label">错误数</span>
          <strong>{result?.errors.length ?? 0}</strong>
        </div>
      </div>
      <Chart result={result} />
      <div className="result-grid">
        <section>
          <h3>触发器时间</h3>
          <div className="scroll-table">
            <table>
              <tbody>
                {(result?.tripTimes ?? []).slice(0, 60).map((trip) => (
                  <tr key={trip.tripNo}>
                    <td>{trip.tripNo}</td>
                    <td>{trip.time}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h3>大编辑摘要</h3>
          <div className="scroll-table">
            <table>
              <tbody>
                {(result?.majorEditFrames ?? []).slice(-20).map((frame) => (
                  <tr key={frame.time}>
                    <td>{frame.time}</td>
                    <td>{frame.successful ?? "-"}</td>
                    <td>{frame.massError ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      {result?.terminationReason ? <p className="notice">{result.terminationReason}</p> : null}
      {job?.artifacts.rstplt ? <p className="muted">rstplt: {job.artifacts.rstplt}</p> : null}
    </div>
  );
}

function ConfigPanel({
  config,
  onChange
}: {
  config: ProjectConfig | null;
  onChange: (config: ProjectConfig) => void;
}) {
  if (!config) return null;
  const update = (patch: Partial<ProjectConfig>) => onChange({ ...config, ...patch });
  return (
    <div className="config">
      <label>
        RELAP5 可执行文件
        <input value={config.exePath} onChange={(event) => update({ exePath: event.target.value })} />
      </label>
      <label>
        物性文件目录
        <input value={config.thermoDir} onChange={(event) => update({ thermoDir: event.target.value })} />
      </label>
      <label>
        作业输出目录
        <input value={config.workRoot} onChange={(event) => update({ workRoot: event.target.value })} />
      </label>
    </div>
  );
}

export default function App() {
  const [rawDeck, setRawDeck] = useState(emptyDeck);
  const [model, setModel] = useState<DeckModel>(defaultModel);
  const [config, setConfig] = useState<ProjectConfig | null>(null);
  const [sourcePath, setSourcePath] = useState<string | undefined>();
  const [result, setResult] = useState<ResultSummary | null>(null);
  const [job, setJob] = useState<RunJob | null>(null);
  const [selectedLine, setSelectedLine] = useState(1);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.relap5.loadConfig().then(async (loadedConfig) => {
      setConfig(loadedConfig);
      const sample = await window.relap5.loadSample();
      if (sample) {
        setSourcePath(sample.path);
        setRawDeck(sample.rawText);
        setModel(sample.model);
        setResult(sample.result);
      } else {
        setSourcePath(undefined);
        setResult(null);
        setModel(await window.relap5.parseDeck(emptyDeck));
      }
    });
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      window.relap5.parseDeck(rawDeck).then(setModel);
    }, 200);
    return () => window.clearTimeout(handle);
  }, [rawDeck]);

  const saveConfig = useCallback(
    async (next: ProjectConfig) => {
      setConfig(next);
      setConfig(await window.relap5.saveConfig(next));
    },
    [setConfig]
  );

  const openDeck = async () => {
    const opened = await window.relap5.openDeck();
    if (!opened) return;
    setSourcePath(opened.path);
    setRawDeck(opened.rawText);
    setModel(opened.model);
    setResult(null);
    setJob(null);
  };

  const loadSample = async () => {
    const sample = await window.relap5.loadSample();
    if (!sample) return;
    setSourcePath(sample.path);
    setRawDeck(sample.rawText);
    setModel(sample.model);
    setResult(sample.result);
    setJob(null);
  };

  const saveDeck = async () => {
    const saved = await window.relap5.saveDeckAs(rawDeck);
    if (saved) setSourcePath(saved);
  };

  const run = async (inputCheckOnly: boolean) => {
    if (!config) return;
    setBusy(true);
    try {
      const response = await window.relap5.runJob({
        rawDeck,
        sourcePath,
        config,
        inputCheckOnly,
        timeoutMs: 900_000
      });
      setJob(response.job);
      setResult(response.result);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app">
      <header className="toolbar">
        <div>
          <h1>RELAP5 图形化工作台</h1>
          <span className="path">{sourcePath ?? "未命名输入卡"}</span>
        </div>
        <button onClick={loadSample}>
          <RotateCcw size={16} /> 加载示例
        </button>
        <button onClick={openDeck}>
          <FileText size={16} /> 打开
        </button>
        <button onClick={saveDeck}>
          <Save size={16} /> 另存
        </button>
        <button onClick={() => run(true)} disabled={busy || !config}>
          <SearchCheck size={16} /> 只检查输入
        </button>
        <button className="primary" onClick={() => run(false)} disabled={busy || !config}>
          <Play size={16} /> 运行
        </button>
        <button disabled={!job?.workDir} onClick={() => job?.workDir && window.relap5.openPath(job.workDir)}>
          <FolderOpen size={16} /> 打开作业目录
        </button>
      </header>

      <main className="workspace">
        <section className="editor-pane">
          <div className="pane-title">
            <strong>输入卡编辑</strong>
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

        <section className="graph-pane">
          <div className="pane-title">
            <strong>节点拓扑图</strong>
            <span>
              {model.volumes.length} 个控制体，{model.junctions.length} 条连接
            </span>
          </div>
          <TopologyView model={model} onSelectLine={setSelectedLine} />
        </section>

        <aside className="side-pane">
          <div className="tabs">
            <span>第 {selectedLine} 行</span>
            <span>{model.components.length} 个组件</span>
          </div>
          <ConfigPanel config={config} onChange={saveConfig} />
          <section>
            <h2>解析诊断</h2>
            <div className="diagnostics">
              {model.diagnostics.length === 0 ? <p className="muted">没有解析错误或警告。</p> : null}
              {model.diagnostics.slice(0, 20).map((diagnostic, index) => (
                <p key={`${diagnostic.lineNo}-${index}`} className={`diag ${diagnostic.severity}`}>
                  {diagnostic.lineNo ? `L${diagnostic.lineNo}: ` : ""}
                  {diagnostic.message}
                </p>
              ))}
            </div>
          </section>
          <section>
            <h2>组件列表</h2>
            <ComponentPanel model={model} />
          </section>
          <section>
            <h2>结果显示</h2>
            <ResultsPanel result={result} job={job} />
          </section>
        </aside>
      </main>
    </div>
  );
}
