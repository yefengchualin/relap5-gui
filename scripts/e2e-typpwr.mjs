import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runRelap } from "../dist-electron/electron/runRelap.js";

const workspaceRoot = resolve(import.meta.dirname, "..", "..");

function findDirectoryContaining(root, requiredFiles) {
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
    if (requiredFiles.every((file) => files.has(file.toLowerCase()))) return current;

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-electron") continue;
      queue.push(join(current, entry.name));
    }
  }
  return null;
}

const sampleDir = findDirectoryContaining(workspaceRoot, ["typpwr.i", "relap53dcol.exe"]);
const thermoDir = findDirectoryContaining(workspaceRoot, ["tpfh2o", "tpfh2on", "tpfd2o"]);

if (!sampleDir || !thermoDir) {
  throw new Error("Cannot locate typpwr.i/relap53dcol.exe or thermodynamic property files.");
}

const inputPath = join(sampleDir, "typpwr.i");
const rawDeck = await readFile(inputPath, "utf8");
const workRoot = join(workspaceRoot, "runs", "gui-e2e");
await mkdir(workRoot, { recursive: true });

const { job, result } = await runRelap({
  rawDeck,
  sourcePath: inputPath,
  config: {
    exePath: join(sampleDir, "relap53dcol.exe"),
    thermoDir,
    workRoot,
    sampleDeckPath: inputPath,
    sampleOutdtaPath: join(sampleDir, "outdta"),
    unitDisplay: "input",
    recentFiles: []
  },
  inputCheckOnly: false,
  timeoutMs: 900_000
});

const checks = [
  ["job succeeded", job.status === "succeeded"],
  ["outdta exists", Boolean(job.artifacts.outdta && existsSync(job.artifacts.outdta))],
  ["rstplt exists", Boolean(job.artifacts.rstplt && existsSync(job.artifacts.rstplt))],
  ["result parsed", Boolean(result)],
  ["no parsed errors", (result?.errors.length ?? 1) === 0],
  ["final time 100 sec", result?.finalTime === 100],
  ["minor edit series", (result?.minorEditSeries[0]?.rows.length ?? 0) >= 50],
  ["major edit frames", (result?.majorEditFrames.length ?? 0) >= 1]
];

for (const [name, ok] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
}

console.log(
  JSON.stringify(
    {
      workDir: job.workDir,
      status: job.status,
      exitCode: job.exitCode,
      finalTime: result?.finalTime,
      minorRows: result?.minorEditSeries[0]?.rows.length ?? 0,
      majorFrames: result?.majorEditFrames.length ?? 0,
      rstplt: job.artifacts.rstplt
    },
    null,
    2
  )
);

if (checks.some(([, ok]) => !ok)) {
  process.exitCode = 1;
}
