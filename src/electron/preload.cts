import { contextBridge, ipcRenderer } from "electron";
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

const api: Relap5Api = {
  loadConfig: () => ipcRenderer.invoke("config:load"),
  saveConfig: (config) => ipcRenderer.invoke("config:save", config),
  loadProject: () => ipcRenderer.invoke("project:load"),
  saveProject: (project) => ipcRenderer.invoke("project:save", project),
  runProjectStep: (project, chainId, stepId, inputCheckOnly) =>
    ipcRenderer.invoke("project:runStep", project, chainId, stepId, inputCheckOnly),
  runProjectChain: (project, chainId, startStepId, inputCheckOnly) =>
    ipcRenderer.invoke("project:runChain", project, chainId, startStepId, inputCheckOnly),
  selectInputFiles: () => ipcRenderer.invoke("files:selectInputFiles"),
  selectRestartRstplt: () => ipcRenderer.invoke("files:selectRestartRstplt"),
  listDirectory: (path) => ipcRenderer.invoke("files:listDirectory", path),
  ensureDirectory: (path) => ipcRenderer.invoke("files:ensureDirectory", path),
  stageSingleInput: (rawDeck, config, restartRstpltPath, stageDir) =>
    ipcRenderer.invoke("case:stageSingleInput", rawDeck, config, restartRstpltPath, stageDir),
  openDeck: () => ipcRenderer.invoke("deck:open"),
  openDeckPath: (path) => ipcRenderer.invoke("deck:openPath", path),
  loadSample: () => ipcRenderer.invoke("sample:load"),
  saveDeckAs: (rawText) => ipcRenderer.invoke("deck:saveAs", rawText),
  parseDeck: (rawText) => ipcRenderer.invoke("deck:parse", rawText),
  parseResultFile: (path) => ipcRenderer.invoke("result:parseFile", path),
  parseRstpltFile: (path) => ipcRenderer.invoke("rstplt:parseFile", path),
  openRstplt: () => ipcRenderer.invoke("rstplt:open"),
  runJob: (request) => ipcRenderer.invoke("job:run", request),
  onRunOutput: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: RunOutputEvent) => callback(payload);
    ipcRenderer.on("job:output", listener);
    return () => ipcRenderer.off("job:output", listener);
  },
  openPath: (path) => ipcRenderer.invoke("shell:openPath", path)
};

contextBridge.exposeInMainWorld("relap5", api);
