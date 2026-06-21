import type {
  ChainRunResponse,
  DeckModel,
  DirectoryFile,
  ProjectConfig,
  RelapProject,
  ResultSummary,
  RstpltDataset,
  RunJob,
  RunOutputEvent,
  RunRequest,
  StepInputFile
} from "../shared/types.js";

export interface Relap5Api {
  loadConfig(): Promise<ProjectConfig>;
  saveConfig(config: ProjectConfig): Promise<ProjectConfig>;
  loadProject(): Promise<RelapProject>;
  saveProject(project: RelapProject): Promise<RelapProject>;
  runProjectStep(
    project: RelapProject,
    chainId: string,
    stepId: string,
    inputCheckOnly?: boolean
  ): Promise<ChainRunResponse>;
  runProjectChain(
    project: RelapProject,
    chainId: string,
    startStepId?: string,
    inputCheckOnly?: boolean
  ): Promise<ChainRunResponse>;
  selectInputFiles(): Promise<StepInputFile[]>;
  selectRestartRstplt(): Promise<StepInputFile | null>;
  listDirectory(path?: string): Promise<DirectoryFile[]>;
  ensureDirectory(path: string): Promise<DirectoryFile[]>;
  stageSingleInput(
    rawDeck: string,
    config: ProjectConfig,
    restartRstpltPath?: string,
    stageDir?: string
  ): Promise<{ workDir: string; inputPath: string; restartPath?: string }>;
  openDeck(): Promise<{ path: string; rawText: string; model: DeckModel } | null>;
  openDeckPath(path: string): Promise<{ path: string; rawText: string; model: DeckModel }>;
  loadSample(): Promise<{ path: string; rawText: string; model: DeckModel; result: ResultSummary | null } | null>;
  saveDeckAs(rawText: string): Promise<string | null>;
  parseDeck(rawText: string): Promise<DeckModel>;
  parseResultFile(path: string): Promise<ResultSummary>;
  parseRstpltFile(path: string): Promise<RstpltDataset>;
  openRstplt(): Promise<RstpltDataset | null>;
  runJob(request: RunRequest): Promise<{ job: RunJob; result: ResultSummary | null }>;
  onRunOutput(callback: (event: RunOutputEvent) => void): () => void;
  openPath(path: string): Promise<string>;
}
