import type { RstpltDataset, RstpltRow, RstpltVariable } from "./types.js";

interface FortranRecord {
  index: number;
  offset: number;
  length: number;
  dataOffset: number;
}

function readAscii(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString("latin1");
}

function readWordLabel(buffer: Buffer, offset: number): string {
  return readAscii(buffer, offset, 8);
}

function cleanLabel(value: string): string {
  return value.replace(/\0/g, "").trim();
}

function parseRecords(buffer: Buffer): { records: FortranRecord[]; warnings: string[] } {
  const records: FortranRecord[] = [];
  const warnings: string[] = [];
  let offset = 0;
  let index = 0;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readInt32LE(offset);
    const dataOffset = offset + 4;
    const endOffset = dataOffset + length;
    if (length < 0 || endOffset + 4 > buffer.length) {
      warnings.push(`Stopped at byte ${offset}: invalid Fortran record length ${length}.`);
      break;
    }

    const trailer = buffer.readInt32LE(endOffset);
    if (trailer !== length) {
      warnings.push(`Record ${index} has mismatched length markers: ${length} / ${trailer}.`);
      break;
    }

    records.push({ index, offset, length, dataOffset });
    offset = endOffset + 4;
    index += 1;
  }

  if (offset < buffer.length) {
    warnings.push(`Ignored ${buffer.length - offset} trailing byte(s) after the last complete record.`);
  }

  return { records, warnings };
}

function readControl(buffer: Buffer, record: FortranRecord): { words: number; wordSize: number } | null {
  if (record.length !== 8) return null;
  return {
    words: buffer.readInt32LE(record.dataOffset),
    wordSize: buffer.readInt32LE(record.dataOffset + 4)
  };
}

function findTaggedRecord(buffer: Buffer, records: FortranRecord[], tag: string): FortranRecord | null {
  return records.find((record) => record.length >= 8 && readWordLabel(buffer, record.dataOffset) === tag) ?? null;
}

function parseTitle(buffer: Buffer, records: FortranRecord[]): string | null {
  for (let i = 0; i < records.length - 1; i += 1) {
    const control = readControl(buffer, records[i]);
    const data = records[i + 1];
    if (!control || control.wordSize !== 8 || control.words * 8 !== data.length) continue;
    const text = readAscii(buffer, data.dataOffset, data.length).trim();
    if (/restart-plot file/i.test(text)) return text.replace(/\s+/g, " ");
  }
  return null;
}

function parsePlotInfo(buffer: Buffer, record: FortranRecord): { variableWords: number; packedWords: number } {
  if (record.length < 24) {
    throw new Error("plotinf record is too short.");
  }

  return {
    variableWords: buffer.readInt32LE(record.dataOffset + 12),
    packedWords: buffer.readInt32LE(record.dataOffset + 20)
  };
}

function parseVariableNames(buffer: Buffer, record: FortranRecord, variableWords: number): string[] {
  const names: string[] = [];
  const availableWords = Math.floor(record.length / 8);
  const words = Math.min(variableWords, availableWords);
  for (let word = 1; word < words; word += 1) {
    names.push(cleanLabel(readWordLabel(buffer, record.dataOffset + word * 8)) || `var_${word}`);
  }
  return names;
}

function parseVariableNumbers(buffer: Buffer, record: FortranRecord, count: number): Array<number | null> {
  const numbers: Array<number | null> = [];
  const availableWords = Math.floor(record.length / 8);
  const words = Math.min(count + 1, availableWords);
  for (let word = 1; word < words; word += 1) {
    const value = buffer.readInt32LE(record.dataOffset + word * 8 + 4);
    numbers.push(value === 0 ? null : value);
  }
  while (numbers.length < count) numbers.push(null);
  return numbers;
}

function makeVariables(names: string[], numbers: Array<number | null>): RstpltVariable[] {
  return names.map((name, index) => {
    const number = numbers[index] ?? null;
    const suffix = number === null ? "" : ` ${number}`;
    return {
      index,
      name,
      number,
      key: `${index}:${name}${suffix}`
    };
  });
}

function parsePlotRecord(buffer: Buffer, record: FortranRecord, variableCount: number): number[] | null {
  if (record.length < 16 || readWordLabel(buffer, record.dataOffset) !== "plotrec ") return null;

  const packedFloatCount = Math.floor((record.length - 8) / 4);
  if (packedFloatCount >= variableCount) {
    const values: number[] = [];
    let offset = record.dataOffset + 8;
    for (let i = 0; i < variableCount; i += 1) {
      values.push(buffer.readFloatLE(offset));
      offset += 4;
    }
    return values;
  }

  const doubleCount = Math.floor((record.length - 8) / 8);
  if (doubleCount >= variableCount) {
    const values: number[] = [];
    let offset = record.dataOffset + 8;
    for (let i = 0; i < variableCount; i += 1) {
      values.push(buffer.readDoubleLE(offset));
      offset += 8;
    }
    return values;
  }

  return null;
}

export function parseRstplt(buffer: Buffer, path?: string): RstpltDataset {
  const parsed = parseRecords(buffer);
  const warnings = [...parsed.warnings];
  const records = parsed.records;
  const plotInfo = findTaggedRecord(buffer, records, "plotinf ");
  const plotNames = findTaggedRecord(buffer, records, "plotalf ");
  const plotNumbers = findTaggedRecord(buffer, records, "plotnum ");

  if (!plotInfo || !plotNames || !plotNumbers) {
    throw new Error("The file does not contain a complete plotinf/plotalf/plotnum header set.");
  }

  const { variableWords, packedWords } = parsePlotInfo(buffer, plotInfo);
  const names = parseVariableNames(buffer, plotNames, variableWords);
  const numbers = parseVariableNumbers(buffer, plotNumbers, names.length);
  const variables = makeVariables(names, numbers);
  const rows: RstpltRow[] = [];

  for (const record of records) {
    const values = parsePlotRecord(buffer, record, variables.length);
    if (!values) continue;
    rows.push({ time: values[0] ?? rows.length, values });
  }

  if (packedWords > 0) {
    const expectedPlotBytes = packedWords * 8;
    const mismatches = records.filter(
      (record) => record.length >= 8 && readWordLabel(buffer, record.dataOffset) === "plotrec " && record.length !== expectedPlotBytes
    );
    if (mismatches.length > 0) {
      warnings.push(`${mismatches.length} plotrec record(s) differ from the plotinf packed length.`);
    }
  }

  if (rows.length === 0) {
    warnings.push("No plotrec time records were found.");
  }

  return {
    path,
    title: parseTitle(buffer, records),
    format: "fortran-sequential",
    variableCount: variables.length,
    timeCount: rows.length,
    variables,
    rows,
    warnings
  };
}
