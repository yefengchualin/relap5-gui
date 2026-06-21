import type {
  CardFamily,
  CardRecord,
  Component,
  DeckModel,
  Diagnostic,
  EditRequest,
  HeatStructure,
  JunctionEdge,
  RelapTable,
  SupportLevel,
  Trip,
  VolumeNode
} from "./types.js";

const SUPPORTED_COMPONENT_TYPES = new Set([
  "pipe",
  "branch",
  "snglvol",
  "tmdpvol",
  "sngljun",
  "tmdpjun",
  "valve",
  "pump"
]);

const COMPONENT_WITH_ONE_VOLUME = new Set(["branch", "snglvol", "tmdpvol", "pump"]);
const COMPONENT_WITH_ZERO_VOLUME = new Set(["sngljun", "tmdpjun", "valve"]);

function tokenize(line: string): string[] {
  let body = "";
  let inQuote = false;
  for (const char of line) {
    if (char === "\"") inQuote = !inQuote;
    if (char === "$" && !inQuote) break;
    body += char;
  }
  body = body.trim();
  if (!body || body.startsWith("*")) return [];
  const tokens: string[] = [];
  let current = "";
  inQuote = false;
  for (const char of body) {
    if (char === "\"") {
      inQuote = !inQuote;
      current += char;
      continue;
    }
    if (/\s/.test(char) && !inQuote) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function parseCardNo(token: string | undefined): number | null {
  if (!token || !/^[+-]?\d+$/.test(token)) return null;
  return Number.parseInt(token, 10);
}

function isComment(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length === 0 || trimmed.startsWith("*");
}

function supportForComponent(type: string | undefined): SupportLevel {
  if (!type) return "unknown";
  return SUPPORTED_COMPONENT_TYPES.has(type.toLowerCase()) ? "supported" : "unsupported";
}

function inferFamily(cardNo: number | null, tokens: string[]): CardFamily {
  if (tokens.length === 0) return "comment";
  if (cardNo === null) return "title";
  if (cardNo >= 300 && cardNo <= 399) return "minor_edit";
  if (cardNo >= 501 && cardNo <= 699) return "trip";
  if (cardNo >= 201 && cardNo <= 299) return "time_step";
  if (cardNo >= 20000000) return "table";
  if (cardNo >= 10_000_000) return "unknown";
  if (cardNo >= 1_000_000 && cardNo % 10_000 === 0) return "component_definition";
  if (cardNo >= 1_000_000) return "component_data";
  return "control";
}

function componentIdFromCard(cardNo: number | null): number | null {
  if (cardNo === null || cardNo < 1_000_000 || cardNo >= 10_000_000) return null;
  return Math.floor(cardNo / 10_000);
}

function parseVolumeRef(token: string | undefined): { id: number; componentId: number; volumeIndex: number } | null {
  const value = parseCardNo(token);
  if (value === null || value < 1_000_000) return null;
  const componentId = Math.floor(value / 1_000_000);
  const volumeIndex = Math.floor((value % 1_000_000) / 10_000);
  return { id: value, componentId, volumeIndex };
}

function makeVolume(id: number, source: VolumeNode["source"]): VolumeNode {
  const componentId = Math.floor(id / 1_000_000);
  const volumeIndex = Math.floor((id % 1_000_000) / 10_000);
  const suffix = volumeIndex > 0 ? String(volumeIndex).padStart(2, "0") : "00";
  return {
    id,
    componentId,
    volumeIndex,
    source,
    label: `${componentId}-${suffix}`
  };
}

function inferDeclaredVolumes(component: Component, cardsByComponent: Map<number, CardRecord[]>): VolumeNode[] {
  const type = component.type.toLowerCase();
  if (COMPONENT_WITH_ONE_VOLUME.has(type)) {
    return [makeVolume(component.id * 1_000_000, "declared")];
  }
  if (COMPONENT_WITH_ZERO_VOLUME.has(type)) {
    return [];
  }
  if (type !== "pipe") {
    return [];
  }

  const componentCards = cardsByComponent.get(component.id) ?? [];
  const countCard = componentCards.find((card) => card.cardNo === component.id * 10_000 + 1);
  const count = countCard ? Number.parseInt(countCard.tokens[1] ?? "", 10) : Number.NaN;
  if (!Number.isFinite(count) || count <= 0) {
    return [];
  }
  return Array.from({ length: count }, (_, index) =>
    makeVolume(component.id * 1_000_000 + (index + 1) * 10_000, "declared")
  );
}

function buildCards(rawText: string): CardRecord[] {
  return rawText.split(/\r?\n/).map((raw, index) => {
    const tokens = tokenize(raw);
    const cardNo = parseCardNo(tokens[0]);
    const family = inferFamily(cardNo, tokens);
    const componentId = componentIdFromCard(cardNo);
    let supportLevel: SupportLevel = "unknown";
    if (family === "component_definition") supportLevel = supportForComponent(tokens[2]);
    if (family === "component_data") supportLevel = "partially_supported";
    if (family === "control" || family === "time_step" || family === "minor_edit" || family === "trip") {
      supportLevel = "partially_supported";
    }

    return {
      lineNo: index + 1,
      raw,
      cardNo,
      tokens,
      comment: isComment(raw) ? raw.trim() : null,
      componentId,
      cardFamily: family,
      supportLevel
    };
  });
}

function buildComponents(cards: CardRecord[], diagnostics: Diagnostic[]): Component[] {
  const seen = new Set<number>();
  const components: Component[] = [];

  for (const card of cards) {
    if (card.cardFamily !== "component_definition" || card.cardNo === null) continue;
    const id = Math.floor(card.cardNo / 10_000);
    const type = (card.tokens[2] ?? "unknown").toLowerCase();
    const component: Component = {
      id,
      name: card.tokens[1] ?? `component-${id}`,
      type,
      lineNo: card.lineNo,
      supportLevel: supportForComponent(type),
      cardNos: [card.cardNo],
      volumeIds: [],
      junctionIds: []
    };

    if (seen.has(id)) {
      diagnostics.push({
        severity: "error",
        lineNo: card.lineNo,
        message: `组件 ${id} 存在重复定义。`
      });
    }
    if (component.supportLevel === "unsupported") {
      diagnostics.push({
        severity: "info",
        lineNo: card.lineNo,
        message: `组件类型 ${type} 暂未纳入结构化编辑，已按原始输入卡保留。`
      });
    }
    seen.add(id);
    components.push(component);
  }

  return components;
}

function buildJunctions(cards: CardRecord[]): JunctionEdge[] {
  const edges: JunctionEdge[] = [];
  const seen = new Set<string>();
  const pumpPorts = new Map<number, { inlet?: { volume: number; lineNo: number; cardNo: number }; outlet?: { volume: number; lineNo: number; cardNo: number } }>();

  for (const card of cards) {
    if (card.cardNo === null || card.cardNo < 1_000_000) continue;
    const componentId = componentIdFromCard(card.cardNo);
    if (componentId === null) continue;

    const localCard = card.cardNo - componentId * 10_000;
    if (localCard === 108 || localCard === 109) {
      const ref = parseVolumeRef(card.tokens[1]);
      if (ref) {
        const ports = pumpPorts.get(componentId) ?? {};
        if (localCard === 108) ports.inlet = { volume: ref.id, lineNo: card.lineNo, cardNo: card.cardNo };
        if (localCard === 109) ports.outlet = { volume: ref.id, lineNo: card.lineNo, cardNo: card.cardNo };
        pumpPorts.set(componentId, ports);
      }
      continue;
    }

    const from = parseVolumeRef(card.tokens[1]);
    const to = parseVolumeRef(card.tokens[2]);
    if (!from || !to) continue;

    const key = `${card.cardNo}:${from.id}:${to.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: key,
      junctionNo: card.cardNo,
      componentId,
      fromVolume: from.id,
      toVolume: to.id,
      lineNo: card.lineNo,
      cardNo: card.cardNo,
      label: `${componentId} @ ${card.cardNo}`
    });
  }

  for (const [componentId, ports] of pumpPorts) {
    if (!ports.inlet || !ports.outlet) continue;
    const key = `pump-${componentId}:${ports.inlet.volume}:${ports.outlet.volume}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: key,
      junctionNo: componentId * 10_000,
      componentId,
      fromVolume: ports.inlet.volume,
      toVolume: ports.outlet.volume,
      lineNo: Math.min(ports.inlet.lineNo, ports.outlet.lineNo),
      cardNo: componentId * 10_000,
      label: `${componentId} pump`
    });
  }

  return edges;
}

function buildHeatStructures(cards: CardRecord[]): HeatStructure[] {
  const groups = new Map<number, HeatStructure>();

  for (const card of cards) {
    if (card.cardNo === null || card.cardNo < 10_000_000 || card.cardNo >= 20_000_000) continue;
    const id = Math.floor(card.cardNo / 10_000);
    const group = groups.get(id) ?? {
      id,
      lineNo: card.lineNo,
      cardNos: [],
      attachedVolumeIds: []
    };
    group.cardNos.push(card.cardNo);
    for (const token of card.tokens.slice(1)) {
      const ref = parseVolumeRef(token);
      if (ref && !group.attachedVolumeIds.includes(ref.id)) group.attachedVolumeIds.push(ref.id);
    }
    groups.set(id, group);
  }

  return [...groups.values()].filter((group) => group.attachedVolumeIds.length > 0).sort((a, b) => a.id - b.id);
}

function buildEditRequests(cards: CardRecord[]): EditRequest[] {
  return cards
    .filter((card) => card.cardNo !== null && card.cardNo >= 300 && card.cardNo <= 399)
    .map((card) => ({
      cardNo: card.cardNo!,
      lineNo: card.lineNo,
      variable: card.tokens[1] ?? "",
      parameter: parseCardNo(card.tokens[2] ?? "")
    }));
}

function buildTrips(cards: CardRecord[]): Trip[] {
  return cards
    .filter((card) => card.cardNo !== null && card.cardNo >= 501 && card.cardNo <= 699)
    .map((card) => ({
      cardNo: card.cardNo!,
      lineNo: card.lineNo,
      expression: card.tokens.slice(1).join(" ")
    }));
}

function buildTables(cards: CardRecord[]): RelapTable[] {
  return cards
    .filter((card) => card.cardFamily === "table" && card.cardNo !== null)
    .map((card) => ({
      cardNo: card.cardNo!,
      lineNo: card.lineNo,
      kind: card.tokens[1] ?? "table",
      tokens: card.tokens
    }));
}

export function insertInputCheckCard(rawText: string): string {
  const lines = rawText.split(/\r?\n/);
  const index101 = lines.findIndex((line) => /^\s*101\s+/i.test(line));
  if (index101 >= 0) {
    lines[index101] = "101 inp-chk";
    return lines.join("\n");
  }

  const index100 = lines.findIndex((line) => /^\s*100\s+/i.test(line));
  if (index100 >= 0) {
    lines.splice(index100 + 1, 0, "101 inp-chk");
    return lines.join("\n");
  }

  lines.unshift("101 inp-chk");
  return lines.join("\n");
}

export function parseDeck(rawText: string): DeckModel {
  const diagnostics: Diagnostic[] = [];
  const cards = buildCards(rawText);
  const components = buildComponents(cards, diagnostics);
  const cardsByComponent = new Map<number, CardRecord[]>();
  for (const card of cards) {
    if (card.componentId === null) continue;
    cardsByComponent.set(card.componentId, [...(cardsByComponent.get(card.componentId) ?? []), card]);
  }

  const volumeMap = new Map<number, VolumeNode>();
  for (const component of components) {
    const componentCards = cardsByComponent.get(component.id) ?? [];
    component.cardNos = componentCards.flatMap((card) => (card.cardNo === null ? [] : [card.cardNo]));
    for (const volume of inferDeclaredVolumes(component, cardsByComponent)) {
      volumeMap.set(volume.id, volume);
    }
  }

  const junctions = buildJunctions(cards);
  for (const edge of junctions) {
    if (edge.fromVolume !== null && !volumeMap.has(edge.fromVolume)) {
      volumeMap.set(edge.fromVolume, makeVolume(edge.fromVolume, "inferred"));
    }
    if (edge.toVolume !== null && !volumeMap.has(edge.toVolume)) {
      volumeMap.set(edge.toVolume, makeVolume(edge.toVolume, "inferred"));
    }
  }
  const componentMap = new Map(components.map((component) => [component.id, component]));
  for (const edge of junctions) {
    const fromComponent = edge.fromVolume === null ? null : Math.floor(edge.fromVolume / 1_000_000);
    const toComponent = edge.toVolume === null ? null : Math.floor(edge.toVolume / 1_000_000);
    if (fromComponent !== null && !componentMap.has(fromComponent)) {
      diagnostics.push({
        severity: "warning",
        lineNo: edge.lineNo,
        message: `连接 ${edge.cardNo} 引用的入口控制体 ${edge.fromVolume} 未找到组件定义。`
      });
    }
    if (toComponent !== null && !componentMap.has(toComponent)) {
      diagnostics.push({
        severity: "warning",
        lineNo: edge.lineNo,
        message: `连接 ${edge.cardNo} 引用的出口控制体 ${edge.toVolume} 未找到组件定义。`
      });
    }
  }

  const volumes = [...volumeMap.values()].sort((a, b) => a.id - b.id);
  for (const volume of volumes) {
    componentMap.get(volume.componentId)?.volumeIds.push(volume.id);
  }
  for (const edge of junctions) {
    componentMap.get(edge.componentId)?.junctionIds.push(edge.junctionNo);
  }

  return {
    rawText,
    cards,
    components,
    volumes,
    junctions,
    heatStructures: buildHeatStructures(cards),
    editRequests: buildEditRequests(cards),
    trips: buildTrips(cards),
    tables: buildTables(cards),
    diagnostics
  };
}

export const supportedComponentTypes = [...SUPPORTED_COMPONENT_TYPES].sort();
