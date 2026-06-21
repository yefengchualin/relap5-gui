import Editor from "@monaco-editor/react";
import * as echarts from "echarts";
import {
  AlertTriangle,
  Box,
  Cloud,
  FileText,
  FolderOpen,
  Gauge,
  GitBranch,
  Network,
  Play,
  Route,
  Save,
  SearchCheck,
  Split,
  Upload,
  Workflow,
  Zap
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactFlow, { Background, Controls, MarkerType, MiniMap, type Edge, type Node } from "reactflow";
import "reactflow/dist/style.css";
import type {
  CaseChain,
  CaseStep,
  CaseStepStatus,
  ChainTemplate,
  DeckModel,
  DirectoryFile,
  ProjectConfig,
  RelapProject,
  ResultSummary,
  RstpltDataset,
  RunJob
} from "../shared/types";
import { configureRelapLanguage } from "./monacoRelap";
import "./styles.css";

const statusText: Record<CaseStepStatus | RunJob["status"], string> = {
  draft: "草稿",
  ready: "可运行",
  blocked: "依赖缺失",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  stale: "上游已更新",
  queued: "排队中",
  timed_out: "超时"
};

const supportText = {
  supported: "已支持",
  partially_supported: "部分支持",
  unsupported: "未结构化",
  unknown: "未知"
} as const;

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

function stepStatusAfterEdit(step: CaseStep, rawDeck: string): CaseStepStatus {
  if (!rawDeck.trim()) return "draft";
  if (step.status === "succeeded") return "stale";
  if (step.status === "blocked") return "blocked";
  return "ready";
}

function activeChain(project: RelapProject | null): CaseChain | null {
  if (!project) return null;
  return project.chains.find((chain) => chain.id === project.activeChainId) ?? project.chains[0] ?? null;
}

function activeStep(chain: CaseChain | null): CaseStep | null {
  if (!chain) return null;
  return chain.steps.find((step) => step.id === chain.activeStepId) ?? chain.steps[0] ?? null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "step"
  );
}

function clientStepFolder(project: RelapProject, chain: CaseChain, step: Pick<CaseStep, "order" | "name">): string {
  return `${project.config.workRoot}\\${project.id}\\${chain.id}\\${String(step.order).padStart(2, "0")}-${slug(step.name)}`;
}

function buildTemplateSteps(project: RelapProject, chain: CaseChain, template: ChainTemplate, baseStep: CaseStep): CaseStep[] {
  const rawDeck = baseStep.rawDeck;
  const sourcePath = baseStep.sourcePath;
  const updatedAt = nowIso();
  const makeStep = (
    id: string,
    order: number,
    name: string,
    type: CaseStep["type"],
    dependsOnStepId?: string
  ): CaseStep => {
    const step: CaseStep = {
      id,
      order,
      name,
      type,
      rawDeck,
      sourcePath,
      inputFiles: [],
      dependsOnStepId,
      restartSource: dependsOnStepId ? { stepId: dependsOnStepId, artifact: "rstplt" } : undefined,
      status: dependsOnStepId ? "blocked" : "ready",
      diagnostics: [],
      updatedAt
    };
    return { ...step, stepFolder: clientStepFolder(project, chain, step) };
  };

  if (template === "steady-only") {
    return [makeStep("steady", 1, "稳态计算", "steady")];
  }
  if (template === "steady-steady-transient") {
    return [
      makeStep("steady", 1, "第一步稳态计算", "steady"),
      makeStep("steady-state-2", 2, "第二步稳态/重启计算", "restart", "steady"),
      makeStep("transient", 3, "第三步瞬态计算", "transient", "steady-state-2")
    ];
  }
  return [
    makeStep("steady", 1, "稳态计算", "steady"),
    makeStep("transient", 2, "瞬态计算", "transient", "steady")
  ];
}

function Chart({ result }: { result: ResultSummary | null | undefined }) {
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

function variableLabel(dataset: RstpltDataset, index: number): string {
  const variable = dataset.variables[index];
  if (!variable) return `var_${index}`;
  return variable.number === null ? `${variable.name} [${variable.index}]` : `${variable.name} ${variable.number}`;
}

function formatNumber(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return "-";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1.0e5 || abs < 1.0e-3) return value.toExponential(5);
  return value.toPrecision(6);
}

function defaultSelectedVariables(dataset: RstpltDataset): number[] {
  return dataset.variables
    .filter((variable) => variable.name.toLowerCase() !== "time")
    .slice(0, 6)
    .map((variable) => variable.index);
}

function RstpltChart({ dataset, selectedIndices }: { dataset: RstpltDataset | null; selectedIndices: number[] }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    if (!dataset || dataset.rows.length === 0 || selectedIndices.length === 0) {
      chart.setOption({
        title: { text: "请选择 rstplt 变量", left: "center", top: "middle", textStyle: { fontSize: 14 } }
      });
      return () => chart.dispose();
    }

    chart.setOption({
      tooltip: { trigger: "axis" },
      legend: { top: 0, type: "scroll" },
      grid: { top: 44, right: 18, bottom: 34, left: 56 },
      xAxis: { type: "value", name: "time (s)" },
      yAxis: { type: "value" },
      dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 4 }],
      series: selectedIndices.map((index) => ({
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
  }, [dataset, selectedIndices]);

  return <div ref={ref} className="chart rstplt-chart" />;
}

function RstpltPanel({ rstpltPath }: { rstpltPath?: string }) {
  const [dataset, setDataset] = useState<RstpltDataset | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadDataset = async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const parsed = await window.relap5.parseRstpltFile(path);
      setDataset(parsed);
      setSelectedIndices(defaultSelectedVariables(parsed));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  const openDataset = async () => {
    setLoading(true);
    setError(null);
    try {
      const opened = await window.relap5.openRstplt();
      if (opened) {
        setDataset(opened);
        setSelectedIndices(defaultSelectedVariables(opened));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  const filteredVariables = useMemo(() => {
    if (!dataset) return [];
    const needle = query.trim().toLowerCase();
    return dataset.variables
      .filter((variable) => {
        if (!needle) return true;
        return `${variable.name} ${variable.number ?? ""} ${variable.index}`.toLowerCase().includes(needle);
      })
      .slice(0, 240);
  }, [dataset, query]);

  const toggleVariable = (index: number) => {
    setSelectedIndices((current) =>
      current.includes(index) ? current.filter((item) => item !== index) : [...current, index].slice(-8)
    );
  };

  const selectedForTable = selectedIndices.slice(0, 8);

  return (
    <div className="rstplt-panel">
      <div className="rstplt-actions">
        <button onClick={openDataset} disabled={loading}>
          <FolderOpen size={16} /> 打开 rstplt
        </button>
        <button disabled={!rstpltPath || loading} onClick={() => rstpltPath && loadDataset(rstpltPath)}>
          读取当前 rstplt
        </button>
      </div>
      {rstpltPath ? <p className="muted">当前结果文件：{rstpltPath}</p> : null}
      {loading ? <p className="notice">正在解析 rstplt 二进制记录...</p> : null}
      {error ? <p className="notice warn">{error}</p> : null}
      {dataset ? (
        <>
          <div className="metric-row rstplt-metrics">
            <div>
              <span className="metric-label">变量数</span>
              <strong>{dataset.variableCount}</strong>
            </div>
            <div>
              <span className="metric-label">时间步</span>
              <strong>{dataset.timeCount}</strong>
            </div>
            <div>
              <span className="metric-label">格式</span>
              <strong>{dataset.format}</strong>
            </div>
          </div>
          <input
            className="rstplt-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索变量名、编号或列号，如 p 100010000"
          />
          <div className="rstplt-variable-list">
            {filteredVariables.map((variable) => (
              <label key={variable.key} className={selectedIndices.includes(variable.index) ? "selected" : ""}>
                <input
                  type="checkbox"
                  checked={selectedIndices.includes(variable.index)}
                  onChange={() => toggleVariable(variable.index)}
                />
                <span>{variableLabel(dataset, variable.index)}</span>
              </label>
            ))}
          </div>
          <RstpltChart dataset={dataset} selectedIndices={selectedIndices} />
          <div className="scroll-table rstplt-table">
            <table>
              <thead>
                <tr>
                  <th>time</th>
                  {selectedForTable.map((index) => (
                    <th key={index}>{variableLabel(dataset, index)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dataset.rows.slice(0, 300).map((row, rowIndex) => (
                  <tr key={`${row.time}-${rowIndex}`}>
                    <td>{formatNumber(row.time)}</td>
                    {selectedForTable.map((index) => (
                      <td key={index}>{formatNumber(row.values[index])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dataset.warnings.map((warning) => (
            <p key={warning} className="notice warn">
              {warning}
            </p>
          ))}
        </>
      ) : (
        <p className="muted">打开或读取 rstplt 后，可搜索变量、勾选曲线并查看时间序列表。</p>
      )}
    </div>
  );
}

function ChainFlow({
  chain,
  selectedStepId,
  onSelectStep
}: {
  chain: CaseChain;
  selectedStepId: string;
  onSelectStep: (stepId: string) => void;
}) {
  const nodes: Node[] = useMemo(
    () =>
      chain.steps.map((step, index) => ({
        id: step.id,
        position: { x: index * 230, y: 24 },
        data: { label: `${step.order}. ${step.name}\n${step.type}\n${statusText[step.status]}` },
        className: `step-node step-${step.status} ${selectedStepId === step.id ? "step-selected" : ""}`
      })),
    [chain.steps, selectedStepId]
  );
  const edges: Edge[] = useMemo(
    () =>
      chain.steps
        .filter((step) => step.dependsOnStepId)
        .map((step) => ({
          id: `${step.dependsOnStepId}-${step.id}`,
          source: step.dependsOnStepId!,
          target: step.id,
          label: step.restartSource?.artifact ?? "rstplt",
          markerEnd: { type: MarkerType.ArrowClosed }
        })),
    [chain.steps]
  );

  return (
    <ReactFlow nodes={nodes} edges={edges} fitView onNodeClick={(_, node) => onSelectStep(node.id)}>
      <Controls />
      <Background />
    </ReactFlow>
  );
}

const connectionComponentTypes = new Set(["sngljun", "tmdpjun", "valve", "pump"]);
const boundaryComponentTypes = new Set(["tmdpvol", "tmdpjun"]);

function componentIcon(type: string) {
  if (type === "pipe") return <Route size={16} />;
  if (type === "branch") return <Split size={16} />;
  if (type === "pump") return <Gauge size={16} />;
  if (type === "valve") return <Zap size={16} />;
  if (boundaryComponentTypes.has(type)) return <Cloud size={16} />;
  if (type === "sngljun") return <Network size={16} />;
  return <Box size={16} />;
}

function TopologyNodeLabel({
  icon,
  title,
  subtitle,
  meta
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  meta?: string;
}) {
  return (
    <div className="topo-label">
      <div className="topo-label-title">
        {icon}
        <strong>{title}</strong>
      </div>
      <span>{subtitle}</span>
      {meta ? <small>{meta}</small> : null}
    </div>
  );
}

function componentSeverity(model: DeckModel, componentId: number): "error" | "warning" | "ok" {
  const component = model.components.find((item) => item.id === componentId);
  if (!component) return "warning";
  const componentLines = new Set(
    model.cards.filter((card) => card.componentId === componentId).map((card) => card.lineNo).concat(component.lineNo)
  );
  if (model.diagnostics.some((diagnostic) => diagnostic.severity === "error" && diagnostic.lineNo && componentLines.has(diagnostic.lineNo))) {
    return "error";
  }
  if (
    component.supportLevel === "unsupported" ||
    component.supportLevel === "unknown" ||
    model.diagnostics.some((diagnostic) => diagnostic.severity === "warning" && diagnostic.lineNo && componentLines.has(diagnostic.lineNo))
  ) {
    return "warning";
  }
  return "ok";
}

function FluidTopologyView({ model, onSelectLine }: { model: DeckModel; onSelectLine: (line: number) => void }) {
  const [expandedPipes, setExpandedPipes] = useState<Set<number>>(new Set());

  const graph = useMemo(() => {
    const componentById = new Map(model.components.map((component) => [component.id, component]));
    const volumeById = new Map(model.volumes.map((volume) => [volume.id, volume]));
    const heatByVolume = new Map<number, number>();
    for (const heat of model.heatStructures) {
      for (const volumeId of heat.attachedVolumeIds) {
        heatByVolume.set(volumeId, (heatByVolume.get(volumeId) ?? 0) + 1);
      }
    }

    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const positions = new Map<string, { x: number; y: number }>();
    const hydraulicComponents = model.components.filter((component) => !connectionComponentTypes.has(component.type));

    const addNode = (node: Node) => {
      nodes.push(node);
      positions.set(node.id, node.position);
    };

    const volumeTargetId = (volumeId: number | null): string | null => {
      if (volumeId === null) return null;
      const volume = volumeById.get(volumeId);
      const componentId = volume?.componentId ?? Math.floor(volumeId / 1_000_000);
      const component = componentById.get(componentId);
      if (component?.type === "pipe" && expandedPipes.has(component.id)) return `v-${volumeId}`;
      return `h-${componentId}`;
    };

    const ensureMissingNode = (id: string, volumeId: number | null) => {
      if (!id.startsWith("h-") || positions.has(id)) return;
      const missingIndex = nodes.filter((node) => String(node.id).startsWith("missing-")).length;
      const componentId = volumeId === null ? id.replace("h-", "") : String(Math.floor(volumeId / 1_000_000));
      addNode({
        id,
        position: { x: (missingIndex % 5) * 220, y: 1200 + Math.floor(missingIndex / 5) * 110 },
        data: {
          lineNo: undefined,
          label: (
            <TopologyNodeLabel
              icon={<AlertTriangle size={16} />}
              title={`缺失 ${componentId}`}
              subtitle={volumeId === null ? "missing endpoint" : String(volumeId)}
              meta="引用端点未找到定义"
            />
          )
        },
        className: "topo-node topo-error"
      });
    };

    hydraulicComponents.forEach((component, index) => {
      const type = component.type.toLowerCase();
      const base = { x: (index % 5) * 250, y: Math.floor(index / 5) * 135 };
      const severity = componentSeverity(model, component.id);
      const heatCount = component.volumeIds.reduce((sum, volumeId) => sum + (heatByVolume.get(volumeId) ?? 0), 0);
      const severityClass = severity === "error" ? "topo-error" : severity === "warning" ? "topo-warning" : "";

      if (type === "pipe" && expandedPipes.has(component.id) && component.volumeIds.length > 0) {
        component.volumeIds.forEach((volumeId, volumeIndex) => {
          const heatCountForVolume = heatByVolume.get(volumeId) ?? 0;
          const volume = volumeById.get(volumeId);
          const id = `v-${volumeId}`;
          addNode({
            id,
            position: { x: base.x + volumeIndex * 92, y: base.y },
            data: {
              lineNo: component.lineNo,
              componentId: component.id,
              label: (
                <TopologyNodeLabel
                  icon={<Route size={16} />}
                  title={`${component.id}-${volume?.volumeIndex ?? volumeIndex + 1}`}
                  subtitle={`${component.name} / PIPE`}
                  meta={heatCountForVolume > 0 ? `HS x${heatCountForVolume}` : "双击折叠"}
                />
              )
            },
            className: `topo-node topo-pipe-volume ${severityClass}`
          });
        });
        component.volumeIds.slice(1).forEach((volumeId, volumeIndex) => {
          edges.push({
            id: `pipe-${component.id}-${volumeIndex}`,
            source: `v-${component.volumeIds[volumeIndex]}`,
            target: `v-${volumeId}`,
            label: "PIPE",
            markerEnd: { type: MarkerType.ArrowClosed },
            className: "topo-internal-edge"
          });
        });
        return;
      }

      addNode({
        id: `h-${component.id}`,
        position: base,
        data: {
          lineNo: component.lineNo,
          componentId: component.id,
          label: (
            <TopologyNodeLabel
              icon={componentIcon(type)}
              title={`${component.id} ${component.name}`}
              subtitle={type.toUpperCase()}
              meta={type === "pipe" ? `${component.volumeIds.length} CV，双击展开` : heatCount > 0 ? `HS x${heatCount}` : undefined}
            />
          )
        },
        className: `topo-node topo-${type} ${boundaryComponentTypes.has(type) ? "topo-boundary" : ""} ${severityClass}`
      });
    });

    for (const edge of model.junctions) {
      const connection = componentById.get(edge.componentId);
      const source = volumeTargetId(edge.fromVolume);
      const target = volumeTargetId(edge.toVolume);
      if (!source || !target) continue;
      ensureMissingNode(source, edge.fromVolume);
      ensureMissingNode(target, edge.toVolume);

      if (connection && connectionComponentTypes.has(connection.type)) {
        const sourcePosition = positions.get(source) ?? { x: 0, y: 0 };
        const targetPosition = positions.get(target) ?? { x: sourcePosition.x + 160, y: sourcePosition.y };
        const connectorId = `j-${connection.id}-${edge.id}`;
        const severity = componentSeverity(model, connection.id);
        addNode({
          id: connectorId,
          position: {
            x: (sourcePosition.x + targetPosition.x) / 2 + 64,
            y: (sourcePosition.y + targetPosition.y) / 2 + 18
          },
          data: {
            lineNo: connection.lineNo,
            componentId: connection.id,
            label: (
              <TopologyNodeLabel
                icon={componentIcon(connection.type)}
                title={`${connection.id} ${connection.name}`}
                subtitle={connection.type.toUpperCase()}
                meta={String(edge.cardNo)}
              />
            )
          },
          className: `topo-node topo-connector topo-${connection.type} ${boundaryComponentTypes.has(connection.type) ? "topo-boundary" : ""} ${
            severity === "error" ? "topo-error" : severity === "warning" ? "topo-warning" : ""
          }`
        });
        edges.push({
          id: `${edge.id}-in`,
          source,
          target: connectorId,
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { lineNo: edge.lineNo }
        });
        edges.push({
          id: `${edge.id}-out`,
          source: connectorId,
          target,
          label: connection.type.toUpperCase(),
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { lineNo: edge.lineNo }
        });
      } else {
        edges.push({
          id: edge.id,
          source,
          target,
          label: connection ? `${connection.id}` : String(edge.cardNo),
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { lineNo: edge.lineNo }
        });
      }
    }

    return { nodes, edges };
  }, [expandedPipes, model]);

  const togglePipe = (componentId: number | undefined) => {
    if (componentId === undefined) return;
    const component = model.components.find((item) => item.id === componentId);
    if (component?.type !== "pipe") return;
    setExpandedPipes((current) => {
      const next = new Set(current);
      if (next.has(componentId)) next.delete(componentId);
      else next.add(componentId);
      return next;
    });
  };

  return (
    <div className="topology-view">
      <div className="topology-hint">PIPE 双击展开/折叠；Heat Structure 以 HS 计数挂在对应控制体旁。</div>
      <ReactFlow
        nodes={graph.nodes}
        edges={graph.edges}
        fitView
        onNodeClick={(_, node) => {
          const lineNo = node.data?.lineNo;
          if (typeof lineNo === "number") onSelectLine(lineNo);
        }}
        onNodeDoubleClick={(_, node) => togglePipe(node.data?.componentId)}
        onEdgeClick={(_, edge) => {
          const lineNo = edge.data?.lineNo;
          if (typeof lineNo === "number") onSelectLine(lineNo);
        }}
      >
        <MiniMap pannable zoomable />
        <Controls />
        <Background />
      </ReactFlow>
    </div>
  );
}

function controlIdFromCard(cardNo: number | null): number | null {
  if (cardNo === null || cardNo < 20_500_000 || cardNo >= 20_600_000 || cardNo % 100 !== 0) return null;
  return Math.floor((cardNo - 20_500_000) / 100);
}

function LogicTopologyView({ model, onSelectLine }: { model: DeckModel; onSelectLine: (line: number) => void }) {
  const graph = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const edgeIds = new Set<string>();

    model.trips.forEach((trip, index) => {
      nodes.push({
        id: `trip-${trip.cardNo}`,
        position: { x: (index % 4) * 250, y: Math.floor(index / 4) * 125 },
        data: {
          lineNo: trip.lineNo,
          label: <TopologyNodeLabel icon={<Workflow size={16} />} title={`Trip ${trip.cardNo}`} subtitle={trip.expression} />
        },
        className: "topo-node topo-logic topo-trip"
      });
      for (const match of trip.expression.matchAll(/\b([5-6]\d\d)\b/g)) {
        const source = `trip-${match[1]}`;
        if (source === `trip-${trip.cardNo}`) continue;
        const id = `${source}-trip-${trip.cardNo}`;
        if (edgeIds.has(id)) continue;
        edgeIds.add(id);
        edges.push({ id, source, target: `trip-${trip.cardNo}`, markerEnd: { type: MarkerType.ArrowClosed }, data: { lineNo: trip.lineNo } });
      }
    });

    const controlCards = model.cards.filter((card) => controlIdFromCard(card.cardNo) !== null);
    controlCards.forEach((card, index) => {
      const controlId = controlIdFromCard(card.cardNo)!;
      nodes.push({
        id: `control-${controlId}`,
        position: { x: (index % 4) * 250, y: 430 + Math.floor(index / 4) * 125 },
        data: {
          lineNo: card.lineNo,
          label: (
            <TopologyNodeLabel
              icon={<Network size={16} />}
              title={`Control ${controlId}`}
              subtitle={`${card.tokens[1] ?? ""} ${card.tokens[2] ?? ""}`.trim()}
              meta={String(card.cardNo)}
            />
          )
        },
        className: "topo-node topo-logic topo-control"
      });
    });

    for (const card of model.cards) {
      if (card.cardNo === null || card.cardNo < 20_500_000 || card.cardNo >= 20_600_000) continue;
      const targetId = Math.floor((card.cardNo - 20_500_000) / 100);
      for (let index = 1; index < card.tokens.length - 1; index += 1) {
        if (card.tokens[index].toLowerCase() !== "cntrlvar") continue;
        const sourceId = Number.parseInt(card.tokens[index + 1], 10);
        if (!Number.isFinite(sourceId) || sourceId === targetId) continue;
        const edgeId = `control-${sourceId}-control-${targetId}`;
        if (edgeIds.has(edgeId)) continue;
        edgeIds.add(edgeId);
        edges.push({
          id: edgeId,
          source: `control-${sourceId}`,
          target: `control-${targetId}`,
          label: "cntrlvar",
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { lineNo: card.lineNo }
        });
      }
    }

    return { nodes, edges };
  }, [model]);

  return (
    <div className="topology-view">
      <div className="topology-hint">Trip 与 Control Variable 在此独立显示，连线表示逻辑依赖或 cntrlvar 引用。</div>
      <ReactFlow
        nodes={graph.nodes}
        edges={graph.edges}
        fitView
        onNodeClick={(_, node) => {
          const lineNo = node.data?.lineNo;
          if (typeof lineNo === "number") onSelectLine(lineNo);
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
    </div>
  );
}

function TopologyView({ model, onSelectLine }: { model: DeckModel; onSelectLine: (line: number) => void }) {
  const [mode, setMode] = useState<"fluid" | "logic">("fluid");

  return (
    <div className="topology-shell">
      <div className="topology-tabs">
        <button className={mode === "fluid" ? "active" : ""} onClick={() => setMode("fluid")}>
          <Route size={16} /> 流体拓扑
        </button>
        <button className={mode === "logic" ? "active" : ""} onClick={() => setMode("logic")}>
          <Workflow size={16} /> 逻辑图
        </button>
      </div>
      {mode === "fluid" ? <FluidTopologyView model={model} onSelectLine={onSelectLine} /> : <LogicTopologyView model={model} onSelectLine={onSelectLine} />}
    </div>
  );
}

function ConfigPanel({
  config,
  onChange
}: {
  config: ProjectConfig;
  onChange: (config: ProjectConfig) => void;
}) {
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

function DependencyPanel({ chain, step }: { chain: CaseChain; step: CaseStep }) {
  const upstream = step.dependsOnStepId ? chain.steps.find((candidate) => candidate.id === step.dependsOnStepId) : null;
  const artifact = step.restartSource?.artifact ?? "rstplt";
  const path =
    artifact === "rstplt"
      ? upstream?.job?.artifacts.rstplt
      : artifact === "plotfl"
        ? upstream?.job?.artifacts.plotfl
        : artifact === "restartDeck"
          ? upstream?.job?.artifacts.inputDeck
          : step.restartSource?.path;

  if (!upstream) {
    return <p className="notice">本步骤没有上游依赖，可以直接运行。</p>;
  }

  return (
    <div className="dependency-box">
      <div>
        <span className="metric-label">依赖步骤</span>
        <strong>{upstream.name}</strong>
      </div>
      <div>
        <span className="metric-label">启动产物</span>
        <strong>{artifact}</strong>
      </div>
      <p className={path ? "notice" : "notice warn"}>{path ? `可用：${path}` : "缺失：请先运行上游步骤生成 rstplt。"}</p>
    </div>
  );
}

function ResultsPanel({ step }: { step: CaseStep }) {
  const result = step.result;
  const job = step.job;
  return (
    <div className="results">
      <div className="metric-row">
        <div>
          <span className="metric-label">Step 状态</span>
          <strong>{statusText[step.status]}</strong>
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
      <h3>rstplt 二进制曲线</h3>
      <RstpltPanel rstpltPath={job?.artifacts.rstplt} />
      {job?.workDir ? <p className="muted">作业目录：{job.workDir}</p> : null}
      {job?.artifacts.rstplt ? <p className="muted">rstplt：{job.artifacts.rstplt}</p> : null}
    </div>
  );
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function FileTable({ files }: { files: DirectoryFile[] }) {
  if (files.length === 0) {
    return <p className="muted">当前文件夹暂无文件，或尚未创建。</p>;
  }
  return (
    <div className="scroll-table files-table">
      <table>
        <thead>
          <tr>
            <th>文件名</th>
            <th>大小</th>
            <th>修改时间</th>
          </tr>
        </thead>
        <tbody>
          {files.map((file) => (
            <tr key={file.path}>
              <td>{file.isDirectory ? `[目录] ${file.name}` : file.name}</td>
              <td>{file.isDirectory ? "-" : formatBytes(file.size)}</td>
              <td>{new Date(file.modifiedAt).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ChainFolderOverview({
  chain,
  folderFiles,
  onSelectStep
}: {
  chain: CaseChain;
  folderFiles: Record<string, DirectoryFile[]>;
  onSelectStep: (stepId: string) => void;
}) {
  return (
    <div className="chain-folder-overview">
      {chain.steps.map((step) => {
        const folder = step.job?.workDir ?? step.stepFolder;
        const files = folderFiles[step.id] ?? [];
        return (
          <button key={step.id} className="folder-card" onClick={() => onSelectStep(step.id)}>
            <strong>
              {step.order}. {step.name}
            </strong>
            <span>{statusText[step.status]}</span>
            <code>{folder ?? "尚未生成 Step 文件夹"}</code>
            <small>{files.length} 个文件/目录</small>
          </button>
        );
      })}
    </div>
  );
}

function StepFilesPanel({
  step,
  files,
  onUpload,
  onRefresh
}: {
  step: CaseStep;
  files: DirectoryFile[];
  onUpload: () => void;
  onRefresh: () => void;
}) {
  const folder = step.job?.workDir ?? step.stepFolder;
  return (
    <div className="step-files-panel">
      <div className="file-actions">
        <button onClick={onUpload}>
          <Upload size={16} /> 上传本 Step 输入文件
        </button>
        <button onClick={onRefresh}>刷新文件夹</button>
        <button disabled={!folder} onClick={() => folder && window.relap5.openPath(folder)}>
          <FolderOpen size={16} /> 打开 Step 文件夹
        </button>
      </div>
      <p className="muted">Step 文件夹：{folder ?? "尚未生成"}</p>
      <h3>已选择的输入文件</h3>
      {step.inputFiles.length === 0 ? (
        <p className="muted">未上传附加输入文件。运行时仍会自动写入当前输入卡为 indta。</p>
      ) : (
        <div className="scroll-table files-table">
          <table>
            <tbody>
              {step.inputFiles.map((file) => (
                <tr key={file.id}>
                  <td>{file.name}</td>
                  <td>{file.size === undefined ? "-" : formatBytes(file.size)}</td>
                  <td>{file.path}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>Step 文件夹内容</h3>
      <FileTable files={files} />
    </div>
  );
}

export default function WorkflowApp() {
  const [project, setProject] = useState<RelapProject | null>(null);
  const [selectedLine, setSelectedLine] = useState(1);
  const [folderFiles, setFolderFiles] = useState<Record<string, DirectoryFile[]>>({});
  const [busy, setBusy] = useState(false);
  const chain = activeChain(project);
  const step = activeStep(chain);
  const model = step?.model ?? emptyModel;

  useEffect(() => {
    window.relap5.loadProject().then(setProject);
  }, []);

  const refreshFolderFiles = async (targetChain = chain) => {
    if (!targetChain) return;
    const pairs = await Promise.all(
      targetChain.steps.map(async (candidate) => {
        const folder = candidate.job?.workDir ?? candidate.stepFolder;
        const files = await window.relap5.listDirectory(folder);
        return [candidate.id, files] as const;
      })
    );
    setFolderFiles(Object.fromEntries(pairs));
  };

  useEffect(() => {
    refreshFolderFiles();
  }, [project?.activeChainId, chain?.steps.map((item) => `${item.id}:${item.status}:${item.job?.workDir}`).join("|")]);

  const updateProject = (updater: (project: RelapProject) => RelapProject) => {
    setProject((current) => (current ? updater(current) : current));
  };

  const selectStep = (stepId: string) => {
    updateProject((current) => ({
      ...current,
      chains: current.chains.map((candidate) =>
        candidate.id === current.activeChainId ? { ...candidate, activeStepId: stepId } : candidate
      )
    }));
  };

  const updateActiveStep = (patch: Partial<CaseStep>) => {
    if (!chain || !step) return;
    const updatedAt = new Date().toISOString();
    updateProject((current) => ({
      ...current,
      updatedAt,
      chains: current.chains.map((candidate) =>
        candidate.id === chain.id
          ? {
              ...candidate,
              updatedAt,
              steps: candidate.steps.map((item) => (item.id === step.id ? { ...item, ...patch, updatedAt } : item))
            }
          : candidate
      )
    }));
  };

  useEffect(() => {
    if (!step) return;
    const rawDeck = step.rawDeck;
    const handle = window.setTimeout(async () => {
      const parsed = await window.relap5.parseDeck(rawDeck);
      updateActiveStep({ model: parsed, diagnostics: parsed.diagnostics });
    }, 250);
    return () => window.clearTimeout(handle);
  }, [step?.id, step?.rawDeck]);

  const updateConfig = (config: ProjectConfig) => {
    updateProject((current) => ({ ...current, config, updatedAt: new Date().toISOString() }));
  };

  const applyTemplate = (template: ChainTemplate) => {
    if (!project || !chain || !step) return;
    const steps = buildTemplateSteps(project, chain, template, step);
    const updatedAt = nowIso();
    setProject({
      ...project,
      updatedAt,
      chains: project.chains.map((candidate) =>
        candidate.id === chain.id
          ? {
              ...candidate,
              activeStepId: steps[0].id,
              steps,
              updatedAt
            }
          : candidate
      )
    });
  };

  const saveProject = async () => {
    if (!project) return;
    setProject(await window.relap5.saveProject(project));
  };

  const openDeckForStep = async () => {
    if (!step) return;
    const opened = await window.relap5.openDeck();
    if (!opened) return;
    updateActiveStep({
      rawDeck: opened.rawText,
      sourcePath: opened.path,
      model: opened.model,
      diagnostics: opened.model.diagnostics,
      status: stepStatusAfterEdit(step, opened.rawText),
      result: null,
      job: undefined
    });
  };

  const uploadInputFilesForStep = async () => {
    if (!step) return;
    const selected = await window.relap5.selectInputFiles();
    if (selected.length === 0) return;
    const existing = new Set(step.inputFiles.map((file) => file.path));
    updateActiveStep({
      inputFiles: [...step.inputFiles, ...selected.filter((file) => !existing.has(file.path))]
    });
  };

  const saveDeckAs = async () => {
    if (!step) return;
    const saved = await window.relap5.saveDeckAs(step.rawDeck);
    if (saved) updateActiveStep({ sourcePath: saved });
  };

  const runStep = async (inputCheckOnly: boolean) => {
    if (!project || !chain || !step) return;
    setBusy(true);
    try {
      const response = await window.relap5.runProjectStep(project, chain.id, step.id, inputCheckOnly);
      setProject(response.project);
      const updatedChain = response.project.chains.find((candidate) => candidate.id === chain.id);
      await refreshFolderFiles(updatedChain);
    } finally {
      setBusy(false);
    }
  };

  const runChain = async (fromCurrent: boolean, inputCheckOnly = false) => {
    if (!project || !chain || !step) return;
    setBusy(true);
    try {
      const response = await window.relap5.runProjectChain(project, chain.id, fromCurrent ? step.id : undefined, inputCheckOnly);
      setProject(response.project);
      const updatedChain = response.project.chains.find((candidate) => candidate.id === chain.id);
      await refreshFolderFiles(updatedChain);
    } finally {
      setBusy(false);
    }
  };

  if (!project || !chain || !step) {
    return <div className="loading">正在加载 RELAP5 项目...</div>;
  }

  return (
    <div className="workflow-app">
      <header className="toolbar">
        <div>
          <h1>RELAP5 计算流程管理平台</h1>
          <span className="path">
            {project.name} / {chain.name} / {step.name}
          </span>
        </div>
        <button onClick={saveProject}>
          <Save size={16} /> 保存项目
        </button>
        <button onClick={openDeckForStep}>
          <FileText size={16} /> 导入本 Step 输入卡
        </button>
        <button onClick={saveDeckAs}>
          <Save size={16} /> 另存输入卡
        </button>
        <button onClick={() => runStep(true)} disabled={busy}>
          <SearchCheck size={16} /> 检查当前 Step
        </button>
        <button className="primary" onClick={() => runStep(false)} disabled={busy}>
          <Play size={16} /> 运行当前 Step
        </button>
        <button onClick={() => runChain(false)} disabled={busy}>
          <GitBranch size={16} /> 运行整条 Chain
        </button>
        <button onClick={() => runChain(true)} disabled={busy}>
          <Play size={16} /> 从当前 Step 运行
        </button>
        <button disabled={!step.job?.workDir} onClick={() => step.job?.workDir && window.relap5.openPath(step.job.workDir)}>
          <FolderOpen size={16} /> 打开作业目录
        </button>
      </header>

      <main className="workflow-layout">
        <aside className="project-sidebar">
          <section>
            <h2>Project</h2>
            <input
              className="title-input"
              value={project.name}
              onChange={(event) => setProject({ ...project, name: event.target.value, updatedAt: new Date().toISOString() })}
            />
            <ConfigPanel config={project.config} onChange={updateConfig} />
          </section>
          <section>
            <h2>Case Chains</h2>
            {project.chains.map((candidate) => (
              <button
                key={candidate.id}
                className={`nav-item ${candidate.id === chain.id ? "active" : ""}`}
                onClick={() => setProject({ ...project, activeChainId: candidate.id })}
              >
                {candidate.name}
              </button>
            ))}
          </section>
          <section>
            <h2>计算流程模板</h2>
            <button className="nav-item" onClick={() => applyTemplate("steady-only")}>
              一步：稳态计算
            </button>
            <button className="nav-item" onClick={() => applyTemplate("steady-transient")}>
              两步：稳态 → 瞬态
            </button>
            <button className="nav-item" onClick={() => applyTemplate("steady-steady-transient")}>
              三步：稳态 → 稳态/重启 → 瞬态
            </button>
          </section>
          <section>
            <h2>Case Steps</h2>
            {chain.steps.map((candidate) => (
              <button
                key={candidate.id}
                className={`step-nav ${candidate.status} ${candidate.id === step.id ? "active" : ""}`}
                onClick={() => selectStep(candidate.id)}
              >
                <span>{candidate.order}. {candidate.name}</span>
                <strong>{statusText[candidate.status]}</strong>
              </button>
            ))}
          </section>
        </aside>

        <section className="workflow-main">
          <div className="chain-map">
            <div className="pane-title">
              <strong>Case Chain 流程</strong>
              <span>{chain.description}</span>
            </div>
            <div className="chain-flow-region">
              <ChainFlow chain={chain} selectedStepId={step.id} onSelectStep={selectStep} />
            </div>
            <ChainFolderOverview chain={chain} folderFiles={folderFiles} onSelectStep={selectStep} />
          </div>

          <div className="step-workspace">
            <section className="editor-pane">
              <div className="pane-title">
                <strong>{step.name} 输入卡</strong>
                <span>{model.cards.filter((card) => card.cardNo !== null).length} 张数据卡</span>
              </div>
              <Editor
                height="100%"
                language="relap5"
                theme="relap5-light"
                beforeMount={configureRelapLanguage}
                value={step.rawDeck}
                onChange={(value) =>
                  updateActiveStep({
                    rawDeck: value ?? "",
                    status: stepStatusAfterEdit(step, value ?? ""),
                    result: null,
                    job: step.status === "succeeded" ? step.job : undefined
                  })
                }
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
                <strong>拓扑与逻辑图</strong>
                <span>
                  {model.components.length} 个组件，{model.volumes.length} 个控制体，{model.junctions.length} 条连接，{model.heatStructures.length} 个热构件
                </span>
              </div>
              <TopologyView model={model} onSelectLine={setSelectedLine} />
            </section>
          </div>
        </section>

        <aside className="side-pane">
          <div className="tabs">
            <span>第 {selectedLine} 行</span>
            <span>{model.components.length} 个组件</span>
          </div>
          <section>
            <h2>Step 依赖</h2>
            <DependencyPanel chain={chain} step={step} />
          </section>
          <section>
            <h2>Step 文件</h2>
            <StepFilesPanel
              step={step}
              files={folderFiles[step.id] ?? []}
              onUpload={uploadInputFilesForStep}
              onRefresh={() => refreshFolderFiles()}
            />
          </section>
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
            <ResultsPanel step={step} />
          </section>
        </aside>
      </main>
    </div>
  );
}
