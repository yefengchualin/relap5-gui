import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { TextDecoder } from "node:util";
import { insertInputCheckCard } from "../shared/deckParser.js";
import { parseOutdta } from "../shared/resultParser.js";
import type { ProjectConfig, ResultSummary, RunJob, RunOutputEvent, RunRequest } from "../shared/types.js";

const PROPERTY_SWITCHES: Record<string, string> = {
  tpfh2o: "-w",
  tpfd2o: "-d",
  tpfh2: "-h",
  tpfli: "-l",
  tpfk: "-k",
  tpfhe: "-b",
  tpfn2: "-e",
  tpfna: "-m",
  tpfnak: "-q",
  tpflipb: "-t",
  tpfnh3: "-u",
  tpfh2on: "-W",
  tpfglyc: "-g",
  tpfblood: "-H",
  tpfbipb: "-L",
  tpfh2o95: "-S",
  tpfco2: "-G",
  tpfhen: "-M",
  tpfxen: "-E",
  tpfhenxen: "-J"
};

function timestampId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `run-${stamp}`;
}

async function fileSha256(path: string): Promise<string> {
  const data = await readFile(path);
  return createHash("sha256").update(data).digest("hex");
}

async function copyThermoFiles(thermoDir: string, workDir: string): Promise<string[]> {
  if (!thermoDir || !existsSync(thermoDir)) return [];
  const copied: string[] = [];
  for (const entry of await readdir(thermoDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().startsWith("tpf")) continue;
    await copyFile(join(thermoDir, entry.name), join(workDir, entry.name));
    copied.push(entry.name);
  }
  return copied;
}

async function copyExtraInputFiles(request: RunRequest, workDir: string): Promise<string[]> {
  const copied: string[] = [];
  for (const file of request.extraInputFiles ?? []) {
    if (!file.path || !existsSync(file.path)) continue;
    const name = basename(file.path);
    if (name.toLowerCase() === "indta" || name.toLowerCase() === "rstplt") continue;
    await copyFile(file.path, join(workDir, name));
    copied.push(name);
  }
  return copied;
}

function buildArgs(copiedThermoFiles: string[]): string[] {
  const args = ["-i", "indta", "-o", "outdta", "-r", "rstplt", "-p", "plotfl"];
  for (const file of copiedThermoFiles) {
    const flag = PROPERTY_SWITCHES[file.toLowerCase()];
    if (flag) args.push(flag, file);
  }
  return args;
}

async function collectArtifacts(workDir: string) {
  const maybe = async (name: string) => {
    const path = join(workDir, name);
    return existsSync(path) ? path : undefined;
  };
  return {
    inputDeck: join(workDir, "indta"),
    outdta: await maybe("outdta"),
    rstplt: await maybe("rstplt"),
    plotfl: await maybe("plotfl"),
    stdout: await maybe("run_stdout.txt"),
    stderr: await maybe("run_stderr.txt")
  };
}

export interface RunRelapOptions {
  onOutput?: (event: RunOutputEvent) => void;
}

export async function runRelap(
  request: RunRequest,
  options: RunRelapOptions = {}
): Promise<{ job: RunJob; result: ResultSummary | null }> {
  const startedAt = new Date();
  const id = timestampId();
  const config: ProjectConfig = request.config;
  const workDir = join(config.workRoot, id);
  await mkdir(workDir, { recursive: true });

  const emitOutput = (stream: RunOutputEvent["stream"], text: string) => {
    options.onOutput?.({ jobId: id, stream, text, at: new Date().toISOString() });
  };

  const stagedDeck = request.inputCheckOnly ? insertInputCheckCard(request.rawDeck) : request.rawDeck;
  const inputPath = join(workDir, "indta");
  await writeFile(inputPath, stagedDeck, "utf8");

  const exeName = basename(config.exePath);
  const stagedExe = join(workDir, exeName);
  await copyFile(config.exePath, stagedExe);
  if (request.restartRstpltPath && existsSync(request.restartRstpltPath)) {
    await copyFile(request.restartRstpltPath, join(workDir, "rstplt"));
    await copyFile(request.restartRstpltPath, join(workDir, "restart_source.rstplt"));
  }
  const copiedInputFiles = await copyExtraInputFiles(request, workDir);
  const copiedThermoFiles = await copyThermoFiles(config.thermoDir, workDir);
  const args = buildArgs(copiedThermoFiles);
  const stdoutPath = join(workDir, "run_stdout.txt");
  const stderrPath = join(workDir, "run_stderr.txt");

  const job: RunJob = {
    id,
    inputPath,
    workDir,
    exePath: config.exePath,
    args,
    status: "running",
    startedAt: startedAt.toISOString(),
    artifacts: { inputDeck: inputPath, stdout: stdoutPath, stderr: stderrPath }
  };

  emitOutput("system", `Working directory: ${workDir}\n`);
  emitOutput("system", `Command: ${stagedExe} ${args.join(" ")}\n`);
  if (request.restartRstpltPath) {
    emitOutput("system", `Restart rstplt staged from: ${request.restartRstpltPath}\n`);
  }

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const stdoutDecoder = new TextDecoder("gb18030");
  const stderrDecoder = new TextDecoder("gb18030");
  const start = performance.now();

  const exitCode = await new Promise<number | null>((resolve) => {
    let child;
    try {
      child = spawn(stagedExe, args, { cwd: workDir, windowsHide: true });
    } catch (error) {
      const text = String(error);
      stderrChunks.push(Buffer.from(text, "utf8"));
      emitOutput("stderr", `${text}\n`);
      resolve(-1);
      return;
    }

    const timeout = setTimeout(() => {
      child.kill();
      job.status = "timed_out";
    }, request.timeoutMs ?? 900_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
      emitOutput("stdout", stdoutDecoder.decode(chunk, { stream: true }));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
      emitOutput("stderr", stderrDecoder.decode(chunk, { stream: true }));
    });
    child.on("error", (error) => {
      const text = String(error);
      stderrChunks.push(Buffer.from(text, "utf8"));
      emitOutput("stderr", `${text}\n`);
      clearTimeout(timeout);
      resolve(-1);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve(code);
    });
  });

  await writeFile(stdoutPath, Buffer.concat(stdoutChunks));
  await writeFile(stderrPath, Buffer.concat(stderrChunks));
  const stdoutTail = stdoutDecoder.decode();
  const stderrTail = stderrDecoder.decode();
  if (stdoutTail) emitOutput("stdout", stdoutTail);
  if (stderrTail) emitOutput("stderr", stderrTail);

  job.endedAt = new Date().toISOString();
  job.elapsedMs = Math.round(performance.now() - start);
  job.exitCode = exitCode;
  if (job.status !== "timed_out") {
    job.status = exitCode === 0 ? "succeeded" : "failed";
  }
  job.artifacts = await collectArtifacts(workDir);
  emitOutput("system", `Process finished with status=${job.status}, exitCode=${exitCode}, elapsedMs=${job.elapsedMs}\n`);

  let result: ResultSummary | null = null;
  if (job.artifacts.outdta) {
    const outdta = await readFile(job.artifacts.outdta, "utf8");
    result = parseOutdta(outdta);
  }

  const files: Record<string, { size: number; sha256: string }> = {};
  for (const entry of await readdir(workDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(workDir, entry.name);
    const info = await stat(path);
    files[entry.name] = { size: info.size, sha256: await fileSha256(path) };
  }
  await writeFile(join(workDir, "run_metadata.json"), JSON.stringify({ job, copiedInputFiles, files }, null, 2), "utf8");

  return { job, result };
}
