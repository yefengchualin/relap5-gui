export type SupportLevel = "supported" | "partially_supported" | "unsupported" | "unknown";

export type CardFamily =
  | "title"
  | "comment"
  | "control"
  | "time_step"
  | "minor_edit"
  | "trip"
  | "component_definition"
  | "component_data"
  | "table"
  | "unknown";

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  lineNo?: number;
  message: string;
}

export interface CardRecord {
  lineNo: number;
  raw: string;
  cardNo: number | null;
  tokens: string[];
  comment: string | null;
  componentId: number | null;
  cardFamily: CardFamily;
  supportLevel: SupportLevel;
}

export interface Component {
  id: number;
  name: string;
  type: string;
  lineNo: number;
  supportLevel: SupportLevel;
  cardNos: number[];
  volumeIds: number[];
  junctionIds: number[];
}

export interface VolumeNode {
  id: number;
  label: string;
  componentId: number;
  volumeIndex: number;
  source: "declared" | "inferred";
}

export interface JunctionEdge {
  id: string;
  junctionNo: number;
  componentId: number;
  fromVolume: number | null;
  toVolume: number | null;
  lineNo: number;
  cardNo: number;
  label: string;
}

export interface HeatStructure {
  id: number;
  lineNo: number;
  cardNos: number[];
  attachedVolumeIds: number[];
}

export interface EditRequest {
  cardNo: number;
  lineNo: number;
  variable: string;
  parameter: number | null;
}

export interface Trip {
  cardNo: number;
  lineNo: number;
  expression: string;
}

export interface RelapTable {
  cardNo: number;
  lineNo: number;
  kind: string;
  tokens: string[];
}

export interface DeckModel {
  rawText: string;
  cards: CardRecord[];
  components: Component[];
  volumes: VolumeNode[];
  junctions: JunctionEdge[];
  heatStructures: HeatStructure[];
  editRequests: EditRequest[];
  trips: Trip[];
  tables: RelapTable[];
  diagnostics: Diagnostic[];
}

export interface RunArtifacts {
  inputDeck: string;
  outdta?: string;
  rstplt?: string;
  plotfl?: string;
  stdout?: string;
  stderr?: string;
}

export interface RunJob {
  id: string;
  inputPath: string;
  workDir: string;
  exePath: string;
  args: string[];
  status: "queued" | "running" | "succeeded" | "failed" | "timed_out";
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  elapsedMs?: number;
  artifacts: RunArtifacts;
}

export interface ResultSeriesPoint {
  time: number;
  values: Record<string, number>;
}

export interface MinorEditSeries {
  labels: string[];
  parameters: string[];
  units: string[];
  rows: ResultSeriesPoint[];
}

export interface MajorEditFrame {
  time: number;
  attempted?: number;
  repeated?: number;
  successful?: number;
  requested?: number;
  massError?: number;
  cpuSeconds?: number;
  rawLines: string[];
}

export interface TripTime {
  tripNo: number;
  time: number;
}

export interface ResultSummary {
  success: boolean;
  finalTime: number | null;
  terminationReason: string | null;
  errors: string[];
  warnings: string[];
  minorEditSeries: MinorEditSeries[];
  majorEditFrames: MajorEditFrame[];
  tripTimes: TripTime[];
}

export interface RstpltVariable {
  index: number;
  name: string;
  number: number | null;
  key: string;
}

export interface RstpltRow {
  time: number;
  values: number[];
}

export interface RstpltDataset {
  path?: string;
  title: string | null;
  format: "fortran-sequential";
  variableCount: number;
  timeCount: number;
  variables: RstpltVariable[];
  rows: RstpltRow[];
  warnings: string[];
}

export interface ProjectConfig {
  exePath: string;
  thermoDir: string;
  workRoot: string;
  sampleDeckPath?: string;
  sampleOutdtaPath?: string;
  unitDisplay: "input" | "si" | "british";
  recentFiles: string[];
}

export interface StepInputFile {
  id: string;
  name: string;
  path: string;
  size?: number;
  modifiedAt?: string;
}

export interface DirectoryFile {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
  modifiedAt: string;
}

export interface RunRequest {
  rawDeck: string;
  sourcePath?: string;
  restartRstpltPath?: string;
  config: ProjectConfig;
  inputCheckOnly?: boolean;
  timeoutMs?: number;
  extraInputFiles?: StepInputFile[];
}

export interface RunOutputEvent {
  jobId: string;
  stream: "stdout" | "stderr" | "system";
  text: string;
  at: string;
}

export type CaseStepType = "steady" | "restart" | "transient" | "accident" | "postprocess";
export type ChainTemplate = "steady-only" | "steady-transient" | "steady-steady-transient";

export type CaseStepStatus =
  | "draft"
  | "ready"
  | "blocked"
  | "running"
  | "succeeded"
  | "failed"
  | "stale";

export interface RestartSource {
  stepId: string;
  artifact: "rstplt" | "plotfl" | "restartDeck" | "custom";
  path?: string;
}

export interface CaseStep {
  id: string;
  order: number;
  name: string;
  type: CaseStepType;
  rawDeck: string;
  sourcePath?: string;
  inputFiles: StepInputFile[];
  stepFolder?: string;
  dependsOnStepId?: string;
  restartSource?: RestartSource;
  status: CaseStepStatus;
  diagnostics: Diagnostic[];
  model?: DeckModel;
  job?: RunJob;
  result?: ResultSummary | null;
  updatedAt: string;
  lastRunAt?: string;
}

export interface CaseChain {
  id: string;
  name: string;
  description?: string;
  activeStepId: string;
  steps: CaseStep[];
  updatedAt: string;
}

export interface RelapProject {
  id: string;
  name: string;
  rootDir: string;
  config: ProjectConfig;
  activeChainId: string;
  chains: CaseChain[];
  createdAt: string;
  updatedAt: string;
}

export interface ChainRunEntry {
  stepId: string;
  skipped?: boolean;
  blockedReason?: string;
  job?: RunJob;
  result?: ResultSummary | null;
}

export interface ChainRunResponse {
  project: RelapProject;
  entries: ChainRunEntry[];
}
