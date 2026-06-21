import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { TextDecoder } from "node:util";
import { fileURLToPath } from "node:url";
import { parseDeck } from "../shared/deckParser.js";
import { parseOutdta } from "../shared/resultParser.js";
import { parseRstplt } from "../shared/rstpltParser.js";
import type {
  CaseChain,
  CaseStep,
  CaseStepStatus,
  ChainRunEntry,
  ChainRunResponse,
  ProjectConfig,
  DirectoryFile,
  RelapProject,
  RstpltDataset,
  RunRequest,
  StepInputFile
} from "../shared/types.js";
import { runRelap } from "./runRelap.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function normalizeRelapText(value: string): string {
  return value.replace(/\u00a0/g, " ");
}

function decodeTextFile(buffer: Buffer): string {
  try {
    return normalizeRelapText(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  } catch {
    return normalizeRelapText(new TextDecoder("gb18030").decode(buffer));
  }
}

async function readRelapText(path: string): Promise<string> {
  return decodeTextFile(await readFile(path));
}

function repoRoot(): string {
  const candidates = [resolve(__dirname, "..", "..", ".."), resolve(__dirname, "..", "..")];
  for (const candidate of candidates) {
    if (findDirectoryContaining(candidate, ["typpwr.i", "relap53dcol.exe", "outdta"])) return candidate;
  }
  return candidates[1];
}

function findDirectoryContaining(root: string, requiredFiles: string[]): string | null {
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    const fileNames = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
    if (requiredFiles.every((file) => fileNames.has(file.toLowerCase()))) return current;

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-electron") continue;
      queue.push(join(current, entry.name));
    }
  }
  return null;
}

function defaultConfig(): ProjectConfig {
  const root = repoRoot();
  const sampleDir = findDirectoryContaining(root, ["typpwr.i", "relap53dcol.exe", "outdta"]);
  const thermoDir = findDirectoryContaining(root, ["tpfh2o", "tpfh2on", "tpfd2o"]) ?? sampleDir ?? root;
  return {
    exePath: sampleDir ? join(sampleDir, "relap53dcol.exe") : join(root, "relap53dcol.exe"),
    thermoDir,
    workRoot: join(root, "runs", "gui"),
    sampleDeckPath: sampleDir ? join(sampleDir, "typpwr.i") : undefined,
    sampleOutdtaPath: sampleDir ? join(sampleDir, "outdta") : undefined,
    unitDisplay: "input",
    recentFiles: []
  };
}

async function configPath(): Promise<string> {
  const dir = app.getPath("userData");
  await mkdir(dir, { recursive: true });
  return join(dir, "project-config.json");
}

async function projectPath(): Promise<string> {
  const dir = app.getPath("userData");
  await mkdir(dir, { recursive: true });
  return join(dir, "relap5-project.json");
}

async function loadConfig(): Promise<ProjectConfig> {
  const defaults = defaultConfig();
  const path = await configPath();
  if (!existsSync(path)) return defaults;
  try {
    const data = JSON.parse(await readFile(path, "utf8")) as Partial<ProjectConfig>;
    const merged = { ...defaults, ...data, recentFiles: data.recentFiles ?? [] };
    if (!existsSync(merged.exePath)) merged.exePath = defaults.exePath;
    if (!existsSync(merged.thermoDir)) merged.thermoDir = defaults.thermoDir;
    if (merged.sampleDeckPath && !existsSync(merged.sampleDeckPath)) merged.sampleDeckPath = defaults.sampleDeckPath;
    if (merged.sampleOutdtaPath && !existsSync(merged.sampleOutdtaPath)) merged.sampleOutdtaPath = defaults.sampleOutdtaPath;
    return merged;
  } catch {
    return defaults;
  }
}

async function saveConfig(config: ProjectConfig): Promise<ProjectConfig> {
  const next = { ...defaultConfig(), ...config };
  await writeFile(await configPath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

function nowIso(): string {
  return new Date().toISOString();
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "step";
}

function stepFolder(project: RelapProject, chain: CaseChain, step: CaseStep): string {
  return join(project.config.workRoot, project.id, chain.id, `${String(step.order).padStart(2, "0")}-${slug(step.name)}`);
}

function stripRuntime(project: RelapProject): RelapProject {
  return {
    ...project,
    chains: project.chains.map((chain) => ({
      ...chain,
      steps: chain.steps.map((step) => ({ ...step, model: undefined }))
    }))
  };
}

function hydrateProject(project: RelapProject): RelapProject {
  return {
    ...project,
    chains: project.chains.map((chain) => ({
      ...chain,
      steps: chain.steps.map((step) => ({
        ...step,
        inputFiles: step.inputFiles ?? [],
        stepFolder: stepFolder(project, chain, step),
        model: parseDeck(step.rawDeck),
        diagnostics: parseDeck(step.rawDeck).diagnostics,
        status: deriveStepStatus(step, chain)
      }))
    }))
  };
}

function dependencyArtifact(step: CaseStep, chain: CaseChain): string | undefined {
  if (!step.dependsOnStepId) return undefined;
  const upstream = chain.steps.find((candidate) => candidate.id === step.dependsOnStepId);
  if (!upstream?.job) return undefined;
  const artifact = step.restartSource?.artifact ?? "rstplt";
  if (artifact === "rstplt") return upstream.job.artifacts.rstplt;
  if (artifact === "plotfl") return upstream.job.artifacts.plotfl;
  if (artifact === "restartDeck") return upstream.job.artifacts.inputDeck;
  return step.restartSource?.path;
}

function deriveStepStatus(step: CaseStep, chain: CaseChain): CaseStepStatus {
  if (step.status === "running") return "running";
  if (!step.rawDeck.trim()) return "draft";
  if (step.job?.status === "failed" || step.job?.status === "timed_out") return "failed";
  if (step.job?.status === "succeeded") {
    const upstream = step.dependsOnStepId ? chain.steps.find((candidate) => candidate.id === step.dependsOnStepId) : null;
    if (upstream?.lastRunAt && step.lastRunAt && upstream.lastRunAt > step.lastRunAt) return "stale";
    return "succeeded";
  }
  if (step.dependsOnStepId && !dependencyArtifact(step, chain)) return "blocked";
  return "ready";
}

async function defaultProject(): Promise<RelapProject> {
  const config = await loadConfig();
  const createdAt = nowIso();
  const root = repoRoot();
  const sampleDeckPath = config.sampleDeckPath;
  const sampleOutdtaPath = config.sampleOutdtaPath;
  const sampleDir = sampleDeckPath ? dirname(sampleDeckPath) : undefined;
  const rawDeck =
    sampleDeckPath && existsSync(sampleDeckPath)
      ? await readRelapText(sampleDeckPath)
      : [
          "=RELAP5 project chain template",
          "100 new transnt",
          "102 british british",
          "105 5.0 6.0 100.0"
        ].join("\n");
  const sampleResult =
    sampleOutdtaPath && existsSync(sampleOutdtaPath) ? parseOutdta(await readRelapText(sampleOutdtaPath)) : null;
  const sampleRstplt = sampleDir ? join(sampleDir, "rstplt") : undefined;
  const steadySucceeded = Boolean(sampleResult && sampleRstplt && existsSync(sampleRstplt));
  const steadyJob = steadySucceeded
    ? {
        id: "sample-steady",
        inputPath: sampleDeckPath ?? "",
        workDir: sampleDir ?? root,
        exePath: config.exePath,
        args: ["sample-existing-output"],
        status: "succeeded" as const,
        startedAt: createdAt,
        endedAt: createdAt,
        exitCode: 0,
        elapsedMs: 0,
        artifacts: {
          inputDeck: sampleDeckPath ?? "",
          outdta: sampleOutdtaPath,
          rstplt: sampleRstplt,
          plotfl: sampleDir ? join(sampleDir, "plotfl") : undefined
        }
      }
    : undefined;

  const steady: CaseStep = {
    id: "steady",
    order: 1,
    name: "稳态计算",
    type: "steady",
    rawDeck,
    sourcePath: sampleDeckPath,
    inputFiles: [],
    status: steadySucceeded ? "succeeded" : "ready",
    diagnostics: [],
    result: sampleResult,
    job: steadyJob,
    updatedAt: createdAt,
    lastRunAt: steadySucceeded ? createdAt : undefined
  };
  const accident: CaseStep = {
    id: "accident",
    order: 2,
    name: "事故瞬态计算",
    type: "accident",
    rawDeck,
    sourcePath: sampleDeckPath,
    inputFiles: [],
    dependsOnStepId: steady.id,
    restartSource: { stepId: steady.id, artifact: "rstplt", path: sampleRstplt },
    status: steadySucceeded ? "ready" : "blocked",
    diagnostics: [],
    updatedAt: createdAt
  };
  const chain: CaseChain = {
    id: "sample-sbloca-chain",
    name: "示例：稳态到事故瞬态",
    description: "第一步稳态计算生成 rstplt，第二步事故瞬态依赖上一步启动文件。",
    activeStepId: steady.id,
    steps: [steady, accident],
    updatedAt: createdAt
  };
  return hydrateProject({
    id: "relap5-demo-project",
    name: "RELAP5 示例流程项目",
    rootDir: join(root, "projects", "relap5-demo-project"),
    config,
    activeChainId: chain.id,
    chains: [chain],
    createdAt,
    updatedAt: createdAt
  });
}

async function loadProject(): Promise<RelapProject> {
  const path = await projectPath();
  if (!existsSync(path)) return defaultProject();
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as RelapProject;
    return hydrateProject({ ...(await defaultProject()), ...raw, config: { ...(await loadConfig()), ...raw.config } });
  } catch {
    return defaultProject();
  }
}

async function saveProject(project: RelapProject): Promise<RelapProject> {
  const next = hydrateProject({ ...project, updatedAt: nowIso() });
  await writeFile(await projectPath(), JSON.stringify(stripRuntime(next), null, 2), "utf8");
  await saveConfig(next.config);
  return next;
}

function findChain(project: RelapProject, chainId: string): CaseChain {
  const chain = project.chains.find((candidate) => candidate.id === chainId);
  if (!chain) throw new Error(`Case chain ${chainId} was not found.`);
  return chain;
}

function findStep(chain: CaseChain, stepId: string): CaseStep {
  const step = chain.steps.find((candidate) => candidate.id === stepId);
  if (!step) throw new Error(`Case step ${stepId} was not found.`);
  return step;
}

async function runProjectStep(
  projectInput: RelapProject,
  chainId: string,
  stepId: string,
  inputCheckOnly = false
): Promise<ChainRunResponse> {
  const project = await saveProject(projectInput);
  const chain = findChain(project, chainId);
  const step = findStep(chain, stepId);
  const artifact = dependencyArtifact(step, chain);
  if (!inputCheckOnly && step.dependsOnStepId && !artifact) {
    step.status = "blocked";
    await saveProject(project);
    return {
      project,
      entries: [{ stepId: step.id, blockedReason: "上游步骤尚未生成可用的 rstplt/启动文件。" }]
    };
  }

  step.status = "running";
  step.result = null;
  const stepRoot = join(project.config.workRoot, project.id, chain.id, `${String(step.order).padStart(2, "0")}-${slug(step.name)}`);
  const response = await runRelap({
    rawDeck: step.rawDeck,
    sourcePath: step.sourcePath,
    config: { ...project.config, workRoot: stepRoot },
    inputCheckOnly,
    timeoutMs: 900_000,
    extraInputFiles: step.inputFiles
  });
  step.job = response.job;
  step.result = response.result;
  step.status = response.job.status === "succeeded" ? "succeeded" : "failed";
  step.lastRunAt = response.job.endedAt ?? nowIso();
  step.updatedAt = nowIso();
  chain.activeStepId = step.id;
  chain.updatedAt = nowIso();
  const saved = await saveProject(project);
  return { project: saved, entries: [{ stepId: step.id, job: response.job, result: response.result }] };
}

async function runProjectChain(
  projectInput: RelapProject,
  chainId: string,
  startStepId?: string,
  inputCheckOnly = false
): Promise<ChainRunResponse> {
  let project = await saveProject(projectInput);
  let chain = findChain(project, chainId);
  const startIndex = startStepId ? chain.steps.findIndex((step) => step.id === startStepId) : 0;
  const entries: ChainRunEntry[] = [];
  for (const step of chain.steps.slice(Math.max(0, startIndex))) {
    const response = await runProjectStep(project, chainId, step.id, inputCheckOnly);
    entries.push(...response.entries);
    project = response.project;
    chain = findChain(project, chainId);
    const latest = findStep(chain, step.id);
    if (latest.status === "failed" || latest.status === "blocked") break;
  }
  return { project, entries };
}

async function toStepInputFile(path: string): Promise<StepInputFile> {
  const info = await stat(path);
  return {
    id: `${path}:${info.mtimeMs}`,
    name: basename(path),
    path,
    size: info.size,
    modifiedAt: info.mtime.toISOString()
  };
}

async function listDirectory(path: string | undefined): Promise<DirectoryFile[]> {
  if (!path || !existsSync(path)) return [];
  const entries = await readdir(path, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(path, entry.name);
      const info = await stat(fullPath);
      return {
        name: entry.name,
        path: fullPath,
        size: entry.isDirectory() ? 0 : info.size,
        isDirectory: entry.isDirectory(),
        modifiedAt: info.mtime.toISOString()
      };
    })
  );
  return files.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
}

async function ensureDirectory(path: string): Promise<DirectoryFile[]> {
  await mkdir(path, { recursive: true });
  return listDirectory(path);
}

async function selectInputFiles(): Promise<StepInputFile[]> {
  const result = await dialog.showOpenDialog({
    title: "选择本 Step 运行需要的输入文件",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "RELAP5 输入与辅助文件", extensions: ["i", "inp", "txt", "dat", "tbl", "rstplt", "r", "*"] }]
  });
  if (result.canceled || result.filePaths.length === 0) return [];
  return Promise.all(result.filePaths.map((path) => toStepInputFile(path)));
}

async function selectRestartRstplt(): Promise<StepInputFile | null> {
  const result = await dialog.showOpenDialog({
    title: "选择上一算例生成的 rstplt 文件",
    properties: ["openFile"],
    filters: [{ name: "RELAP5 rstplt", extensions: ["rstplt", "r", "bin", "*"] }]
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return toStepInputFile(result.filePaths[0]);
}

async function stageSingleCaseInput(
  rawDeck: string,
  config: ProjectConfig,
  restartRstpltPath?: string,
  stageDir?: string
): Promise<{ workDir: string; inputPath: string; restartPath?: string }> {
  const workDir = stageDir || join(config.workRoot, "projects", "Project-1", "Case-1");
  await mkdir(workDir, { recursive: true });
  const inputPath = join(workDir, "indta");
  await writeFile(inputPath, rawDeck, "utf8");

  let restartPath: string | undefined;
  if (restartRstpltPath && existsSync(restartRstpltPath)) {
    restartPath = join(workDir, "rstplt");
    await copyFile(restartRstpltPath, restartPath);
  }

  return { workDir, inputPath, restartPath };
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: "#f7f9fb",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const diagnosticPath = process.env.RELAP5_GUI_DIAG_PATH;
  const diagnosticAction = process.env.RELAP5_GUI_DIAG_ACTION;
  const diagnostics: Array<Record<string, unknown>> = [];
  if (diagnosticPath) {
    window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
      diagnostics.push({ type: "console", level, message, line, sourceId });
    });
    window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      diagnostics.push({ type: "did-fail-load", errorCode, errorDescription, validatedURL });
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      diagnostics.push({ type: "render-process-gone", details });
    });
    window.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        try {
          let actionSummary = null;
          if (diagnosticAction === "run-chain") {
            actionSummary = await window.webContents.executeJavaScript(`(async () => {
              const project = await window.relap5.loadProject();
              const chain = project.chains.find((item) => item.id === project.activeChainId) ?? project.chains[0];
              const response = await window.relap5.runProjectChain(project, chain.id, undefined, false);
              const updatedChain = response.project.chains.find((item) => item.id === chain.id);
              return {
                entries: response.entries.map((entry) => ({
                  stepId: entry.stepId,
                  status: entry.job?.status ?? (entry.blockedReason ? "blocked" : "skipped"),
                  exitCode: entry.job?.exitCode,
                  finalTime: entry.result?.finalTime ?? null,
                  rstplt: entry.job?.artifacts?.rstplt ?? null,
                  blockedReason: entry.blockedReason ?? null
                })),
                steps: (updatedChain?.steps ?? []).map((step) => ({
                  id: step.id,
                  status: step.status,
                  finalTime: step.result?.finalTime ?? null,
                  hasRstplt: Boolean(step.job?.artifacts?.rstplt)
                }))
              };
            })()`);
          }
          const snapshot = await window.webContents.executeJavaScript(`({
            title: document.title,
            url: location.href,
            rootChildCount: document.getElementById("root")?.childElementCount ?? -1,
            bodyText: document.body.innerText,
            hasRelap5Api: Boolean(window.relap5)
          })`);
          await mkdir(dirname(diagnosticPath), { recursive: true });
          await writeFile(diagnosticPath, JSON.stringify({ snapshot, diagnostics, actionSummary }, null, 2), "utf8");
        } finally {
          app.quit();
        }
      }, 1500);
    });
  }

  const rendererIndex = join(__dirname, "..", "..", "dist", "index.html");
  if (process.env.VITE_DEV_SERVER_URL || (!app.isPackaged && !existsSync(rendererIndex))) {
    window.loadURL(process.env.VITE_DEV_SERVER_URL ?? "http://127.0.0.1:5173");
  } else {
    window.loadFile(rendererIndex);
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("config:load", loadConfig);
ipcMain.handle("config:save", async (_event, config: ProjectConfig) => saveConfig(config));
ipcMain.handle("project:load", loadProject);
ipcMain.handle("project:save", async (_event, project: RelapProject) => saveProject(project));
ipcMain.handle(
  "project:runStep",
  async (_event, project: RelapProject, chainId: string, stepId: string, inputCheckOnly?: boolean) =>
    runProjectStep(project, chainId, stepId, Boolean(inputCheckOnly))
);
ipcMain.handle(
  "project:runChain",
  async (_event, project: RelapProject, chainId: string, startStepId?: string, inputCheckOnly?: boolean) =>
    runProjectChain(project, chainId, startStepId, Boolean(inputCheckOnly))
);
ipcMain.handle("files:selectInputFiles", selectInputFiles);
ipcMain.handle("files:selectRestartRstplt", selectRestartRstplt);
ipcMain.handle("files:listDirectory", async (_event, path: string | undefined) => listDirectory(path));
ipcMain.handle("files:ensureDirectory", async (_event, path: string) => ensureDirectory(path));
ipcMain.handle(
  "case:stageSingleInput",
  async (_event, rawDeck: string, config: ProjectConfig, restartRstpltPath?: string, stageDir?: string) =>
    stageSingleCaseInput(rawDeck, config, restartRstpltPath, stageDir)
);

ipcMain.handle("deck:open", async () => {
  const result = await dialog.showOpenDialog({
    title: "打开 RELAP5 输入卡",
    properties: ["openFile"],
    filters: [{ name: "RELAP5 输入卡", extensions: ["i", "inp", "txt", "*"] }]
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const path = result.filePaths[0];
  const rawText = await readRelapText(path);
  const config = await loadConfig();
  await saveConfig({
    ...config,
    recentFiles: [path, ...config.recentFiles.filter((item: string) => item !== path)].slice(0, 10)
  });
  return { path, rawText, model: parseDeck(rawText) };
});

ipcMain.handle("deck:openPath", async (_event, path: string) => {
  const rawText = await readRelapText(path);
  return { path, rawText, model: parseDeck(rawText) };
});

ipcMain.handle("sample:load", async () => {
  const config = await loadConfig();
  if (!config.sampleDeckPath || !existsSync(config.sampleDeckPath)) return null;
  const rawText = await readRelapText(config.sampleDeckPath);
  const result =
    config.sampleOutdtaPath && existsSync(config.sampleOutdtaPath)
      ? parseOutdta(await readRelapText(config.sampleOutdtaPath))
      : null;
  return { path: config.sampleDeckPath, rawText, model: parseDeck(rawText), result };
});

ipcMain.handle("deck:saveAs", async (_event, rawText: string) => {
  const result = await dialog.showSaveDialog({
    title: "另存 RELAP5 输入卡",
    defaultPath: "indta",
    filters: [{ name: "RELAP5 输入卡", extensions: ["i", "inp", "txt"] }]
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, rawText, "utf8");
  return result.filePath;
});

ipcMain.handle("deck:parse", async (_event, rawText: string) => parseDeck(rawText));
ipcMain.handle("result:parseFile", async (_event, path: string) => parseOutdta(await readRelapText(path)));
ipcMain.handle("rstplt:parseFile", async (_event, path: string): Promise<RstpltDataset> => parseRstplt(await readFile(path), path));
ipcMain.handle("rstplt:open", async (): Promise<RstpltDataset | null> => {
  const result = await dialog.showOpenDialog({
    title: "打开 RELAP5 rstplt 二进制结果文件",
    properties: ["openFile"],
    filters: [{ name: "RELAP5 rstplt", extensions: ["rstplt", "r", "bin", "*"] }]
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const path = result.filePaths[0];
  return parseRstplt(await readFile(path), path);
});
ipcMain.handle("job:run", async (event, request: RunRequest) =>
  runRelap(request, {
    onOutput: (payload) => event.sender.send("job:output", payload)
  })
);
ipcMain.handle("shell:openPath", async (_event, path: string) => shell.openPath(path));
