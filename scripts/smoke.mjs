import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");

function tokenise(line) {
  const trimmed = line.split("$", 1)[0].trim();
  if (!trimmed || trimmed.startsWith("*")) return [];
  return trimmed.split(/\s+/);
}

function parseDeck(raw) {
  const supported = new Set(["pipe", "branch", "snglvol", "tmdpvol", "sngljun", "tmdpjun", "valve", "pump"]);
  const lines = raw.split(/\r?\n/);
  const cards = [];
  const components = [];
  const junctions = [];

  for (let index = 0; index < lines.length; index += 1) {
    const tokens = tokenise(lines[index]);
    const cardNo = /^\d+$/.test(tokens[0] ?? "") ? Number(tokens[0]) : null;
    cards.push({ lineNo: index + 1, cardNo, tokens });
    if (cardNo !== null && cardNo >= 1_000_000 && cardNo % 10_000 === 0) {
      const type = (tokens[2] ?? "").toLowerCase();
      components.push({ id: Math.floor(cardNo / 1_000_000), type, supported: supported.has(type) });
    }
    if (cardNo !== null && cardNo >= 1_000_000) {
      const from = Number(tokens[1]);
      const to = Number(tokens[2]);
      if (Number.isFinite(from) && from >= 1_000_000 && Number.isFinite(to) && to >= 1_000_000) {
        junctions.push({ cardNo, from, to });
      }
    }
  }
  return { cards, components, junctions };
}

function numbers(line) {
  return [...line.matchAll(/[-+]?(?:(?:\d+\.\d*)|(?:\.\d+)|(?:\d+))(?:[EeDd][-+]?\d+)?/g)].map((match) =>
    Number.parseFloat(match[0].replace(/[Dd]/, "E"))
  );
}

function parseOutdta(raw) {
  const minorBlocks = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*MINOR EDIT\s*$/i.test(lines[i])) continue;
    let rows = 0;
    for (let cursor = i + 4; cursor < lines.length; cursor += 1) {
      const trimmed = lines[cursor].trim();
      if (!trimmed) continue;
      if (!/^[-+]?(?:\d|\.)/.test(trimmed)) break;
      if (numbers(trimmed).length > 1) rows += 1;
    }
    minorBlocks.push(rows);
  }
  const final = raw.match(/Final time=\s*([-\d.EeDd+]+)\s*sec\s+advancements attempted=\s*(\d+)/i);
  return {
    finalTime: final ? Number.parseFloat(final[1].replace(/[Dd]/, "E")) : null,
    attempted: final ? Number.parseInt(final[2], 10) : null,
    minorBlocks,
    success: /Input processing completed successfully/i.test(raw)
  };
}

const deck = parseDeck(await readFile(resolve(root, "示例卡", "typpwr.i"), "utf8"));
const outdta = parseOutdta(await readFile(resolve(root, "示例卡", "outdta"), "utf8"));

const checks = [
  ["data cards", deck.cards.filter((card) => card.cardNo !== null).length > 1400],
  ["supported components", deck.components.filter((component) => component.supported).length >= 10],
  ["junction edges", deck.junctions.length >= 20],
  ["outdta success", outdta.success],
  ["final time", outdta.finalTime === 100],
  ["minor edit rows", outdta.minorBlocks.some((count) => count >= 50)]
];

for (const [name, ok] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
}

if (checks.some(([, ok]) => !ok)) {
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify(
      {
        cards: deck.cards.filter((card) => card.cardNo !== null).length,
        components: deck.components.length,
        junctions: deck.junctions.length,
        finalTime: outdta.finalTime,
        attempted: outdta.attempted
      },
      null,
      2
    )
  );
}
