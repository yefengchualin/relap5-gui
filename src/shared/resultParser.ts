import type { MajorEditFrame, MinorEditSeries, ResultSeriesPoint, ResultSummary, TripTime } from "./types.js";

const NUMBER_RE = /[-+]?(?:(?:\d+\.\d*)|(?:\.\d+)|(?:\d+))(?:[EeDd][-+]?\d+)?/g;

function numbers(line: string): number[] {
  return [...line.matchAll(NUMBER_RE)].map((match) => Number.parseFloat(match[0].replace(/[Dd]/, "E")));
}

function splitColumns(line: string): string[] {
  return line
    .replace(/^1\s+/, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function parseMinorEdits(lines: string[]): MinorEditSeries[] {
  const series: MinorEditSeries[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*MINOR EDIT\s*$/i.test(lines[i])) continue;
    const labels = splitColumns(lines[i + 1] ?? "");
    if (labels.length < 2 || labels[0].toLowerCase() !== "time") continue;
    const parameters = splitColumns(lines[i + 2] ?? "");
    const units = splitColumns(lines[i + 3] ?? "");
    const rows: ResultSeriesPoint[] = [];
    let cursor = i + 4;

    while (cursor < lines.length) {
      const trimmed = lines[cursor].trim();
      if (!trimmed) {
        cursor += 1;
        continue;
      }
      if (!/^[-+]?(?:\d|\.)/.test(trimmed)) break;
      const values = numbers(trimmed);
      if (values.length >= labels.length) {
        const pointValues: Record<string, number> = {};
        for (let column = 1; column < labels.length; column += 1) {
          const parameter = parameters[column] && parameters[column] !== labels[column] ? parameters[column] : "";
          const key = parameter ? `${labels[column]} ${parameter}` : labels[column];
          pointValues[key] = values[column];
        }
        rows.push({ time: values[0], values: pointValues });
      }
      cursor += 1;
    }

    if (rows.length > 0) {
      series.push({ labels, parameters, units, rows });
    }
  }
  return series;
}

function parseMajorEdits(lines: string[]): MajorEditFrame[] {
  const frames: MajorEditFrame[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/MAJOR EDIT !!!time=\s*([-\d.EeDd+]+)/);
    if (!match) continue;
    const rawLines = lines.slice(i, Math.min(i + 5, lines.length));
    const frame: MajorEditFrame = {
      time: Number.parseFloat(match[1].replace(/[Dd]/, "E")),
      rawLines
    };

    for (const line of rawLines) {
      const attempted = line.match(/attempted adv:\s*tot\.=\s*(\d+)/i);
      const repeated = line.match(/repeated adv:\s*tot\.=\s*(\d+)/i);
      const successful = line.match(/successful adv:\s*tot\.=\s*(\d+)/i);
      const requested = line.match(/requested adv:\s*tot\.=\s*(\d+)/i);
      const mass = line.match(/m(?:s|ass)?\.?red=\s*([-\d.EeDd+]+)/i);
      const cpu = line.match(/cpu=\s*([-\d.EeDd+]+)\s*sec/i);
      if (attempted) frame.attempted = Number.parseInt(attempted[1], 10);
      if (repeated) frame.repeated = Number.parseInt(repeated[1], 10);
      if (successful) frame.successful = Number.parseInt(successful[1], 10);
      if (requested) frame.requested = Number.parseInt(requested[1], 10);
      if (mass) frame.massError = Number.parseFloat(mass[1].replace(/[Dd]/, "E"));
      if (cpu) frame.cpuSeconds = Number.parseFloat(cpu[1].replace(/[Dd]/, "E"));
    }
    frames.push(frame);
  }
  return frames;
}

function parseTripTimes(lines: string[]): TripTime[] {
  const trips = new Map<number, number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (!/Trip number,\s*trip time/i.test(lines[i])) continue;
    for (let cursor = i + 1; cursor < Math.min(i + 8, lines.length); cursor += 1) {
      const values = numbers(lines[cursor]);
      for (let index = 0; index + 1 < values.length; index += 2) {
        const tripNo = Math.trunc(values[index]);
        if (tripNo >= 0) trips.set(tripNo, values[index + 1]);
      }
    }
  }
  return [...trips.entries()]
    .map(([tripNo, time]) => ({ tripNo, time }))
    .sort((a, b) => a.tripNo - b.tripNo);
}

function isErrorLine(line: string): boolean {
  const lower = line.toLowerCase();
  if (lower.includes("not an error")) return false;
  if (lower.includes("error recovery")) return false;
  if (lower.includes("mass error")) return false;
  if (lower.includes("err.est")) return false;
  if (/^\s*\*+\s*$/.test(line)) return false;
  if (/\bfatal\b/i.test(line)) return true;
  if (/\berror\b/i.test(line)) return true;
  return /terminated by .*error/i.test(line);
}

function isWarningLine(line: string): boolean {
  if (/\bwarning\b/i.test(line)) return true;
  if (!line.includes("$$$$$$$$")) return false;
  if (/Input processing completed successfully/i.test(line)) return false;
  if (/not an error/i.test(line)) return false;
  return true;
}

export function parseOutdta(rawText: string): ResultSummary {
  const lines = rawText.split(/\r?\n/);
  const errors = lines.filter(isErrorLine);
  const warnings = lines.filter(isWarningLine);
  const finalMatch = rawText.match(/Final time=\s*([-\d.EeDd+]+)\s*sec\s+advancements attempted=\s*(\d+)/i);
  const terminationMatch = rawText.match(/Transient terminated by\s+([^\r\n.]+\.?)/i);
  const success = /Input processing completed successfully/i.test(rawText) && errors.length === 0;

  return {
    success,
    finalTime: finalMatch ? Number.parseFloat(finalMatch[1].replace(/[Dd]/, "E")) : null,
    terminationReason: terminationMatch ? terminationMatch[1].trim() : null,
    errors,
    warnings,
    minorEditSeries: parseMinorEdits(lines),
    majorEditFrames: parseMajorEdits(lines),
    tripTimes: parseTripTimes(lines)
  };
}
