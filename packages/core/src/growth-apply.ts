import { canvasSpecFromObject } from "./canvas-spec.js";
import { parseCanvasIntent, type CanvasIntent } from "./canvas-intent.js";
import { EnsoError } from "./errors.js";
import { GrowthBlocked, growLayout, type GrowthEdge, type GrowthNode, type GrowthSpot } from "./growth-layout.js";
import { CANVAS_WORLD_HOME, centeringOffset, contextNodeBox, contextObject, existingContent, readArray } from "./layout-centering.js";
import { noteCardSize, ANNOTATION_GEOMETRY, CARD_GEOMETRY, SYMBOL_GEOMETRY, computeCanvasLayout, isSymbolAppearance, linkCrossings } from "./layout.js";
import { markWorldBox } from "./mark-model.js";
import { noteMatches } from "./note-identity.js";
import { clearOfLinks, drawnLink, linkReads, readableBend, regionTitleBox, unreadableCount, type DrawnLink, type Scene } from "./readability.js";
import { boundsBox, centeredBox as centered, inflate, overlaps, sameBox, unionBoxes as union, type WorldBox } from "./world-box.js";

/** A growth ends after this long without a write. */
export const GROWTH_QUIET_MS = 120_000;
const MOVE_TOLERANCE = 0.5;

export type Direction = "TB" | "LR";
export type GrowthMember = GrowthSpot & { note: string; fixed: boolean; x: number; y: number; region?: string };
/** A Region the growth wrote, with the box it last wrote. `drawn` Regions began in this growth and may shrink. */
export type GrowthRegion = { title: string; drawn: boolean; box: WorldBox };
export type Growth = {
  canvasID: string;
  startedAt: number;
  lastWriteAt: number;
  direction: Direction;
  symbols: boolean;
  anchor: Point;
  nodes: GrowthMember[];
  regions: GrowthRegion[];
};
export type GrowthEnd = "quiet" | "moved" | "canvas" | "tidy";
export type GrowthReport = {
  status: "started" | "continued" | "ended";
  endedBecause?: GrowthEnd;
  placed: string[];
  moved: string[];
  /** Placed Nodes that found no spot within reach where every Link and label reads. */
  crowded?: string[];
  regions: { drawn: string[]; resized: string[]; removed: string[] };
  tidy?: { applied: boolean; crossingsBefore: number; crossingsAfter: number; unreadableBefore?: number; unreadableAfter?: number };
};
export type GrowthPlan = { intent: CanvasIntent; growth: Growth | undefined; report?: GrowthReport };

type Point = { x: number; y: number };
type Item = Record<string, unknown>;
type LabelledEdge = GrowthEdge & { label?: string; fontSize?: number; bend?: Point; labelOffset?: Point };
type Geometry = Record<keyof typeof CARD_GEOMETRY, number>;
/** `touched` Regions are the ones this write declares, adds members to, removes members from, or moves members of. Only they are written. */
type Region = { title: string; id?: string; color?: string | null; base?: WorldBox; drawn: boolean; declared: boolean; touched: boolean; members: Set<string> };

/**
 * The room a Link label of about five words takes at the app's 14pt label size: one line of
 * text, with a margin that keeps it off the Nodes at both ends.
 */
export const LINK_LABEL_ROOM = { width: 200, height: 22, margin: 24 } as const;

/**
 * World distance between neighboring ranks and slots. A rank step holds a Node plus the room
 * a Link label needs along the flow, and never less than two Region paddings plus a margin,
 * so members of neighboring Regions stay in their rank. Slots keep the density's step, and the
 * half-step search opens the same Region clearance across ranks.
 */
export function growthSteps(geometry: Geometry, direction: Direction): { rank: number; slot: number } {
  const label = (direction === "TB" ? LINK_LABEL_ROOM.height : LINK_LABEL_ROOM.width) + 2 * LINK_LABEL_ROOM.margin;
  const region = 2.5 * geometry.clusterPadding;
  const size = direction === "TB" ? geometry.nodeHeight : geometry.nodeWidth;
  return { rank: size + Math.max(label, region), slot: direction === "TB" ? geometry.colStep : geometry.rowStep };
}

const OLDER = "older:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether this intent changes the graph, which is when a running growth continues. */
export function changesGraph(intent: CanvasIntent): boolean {
  return Boolean(intent.tidy)
    || intent.regions.length > 0
    || intent.nodes.some((node) => node.mode === "place" || node.mode === "remove")
    || intent.links.some((link) => link.mode === "create" || link.mode === "remove");
}

export function planGrowth(intent: CanvasIntent, context: unknown, previous: Growth | undefined, canvasID: string, now: number): GrowthPlan {
  const canvas = readCanvas(context, intent.nodes);
  const { growth: continued, ended } = continueGrowth(previous, canvas, canvasID, now);
  const grows = Boolean(intent.tidy)
    || intent.regions.length > 0
    || intent.nodes.some((node) => node.kind === "note" && node.mode === "place" && ((node.x === undefined && canvas.find(node.note) === undefined) || node.in !== undefined))
    || (continued !== undefined && changesGraph(intent));
  if (!grows) {
    const filled = bendLinks(placeAnnotations(intent, canvas, continued?.direction ?? intent.direction ?? "TB", continued), canvas, continued);
    return { intent: filled, growth: continued && { ...continued, lastWriteAt: now } };
  }

  const direction = continued?.direction ?? intent.direction ?? "TB";
  const placing = intent.nodes.flatMap((node) => node.kind === "note" && node.mode === "place" ? [node] : []);
  const symbols = continued?.symbols ?? (placing.length > 0 && placing.every((node) => isSymbolAppearance(node.appearance)));
  const geometry = symbols ? SYMBOL_GEOMETRY : CARD_GEOMETRY;
  const padding = geometry.clusterPadding;
  const members = (continued?.nodes ?? []).filter((node) => !removes(intent, node.note, canvas));
  const inGrowth = (selector: string): GrowthMember | undefined => members.find((node) => sameNote(node.note, selector, canvas));
  const fresh = placing.filter((node) => !inGrowth(node.note) && canvas.find(node.note) === undefined);
  const tracked = (selector: string): string | undefined => inGrowth(selector)?.note ?? fresh.find((node) => sameNote(node.note, selector, canvas))?.note;
  const edges = graphEdges(intent, canvas, tracked);
  const older = (key: string): Item | undefined => key.startsWith(OLDER) ? canvas.nodes.find((node) => node.id === key.slice(OLDER.length)) : undefined;
  const regions = collectRegions(intent, canvas, continued, members, fresh);
  const regionOf = (key: string): Region | undefined => [...regions.values()].find((region) => region.members.has(key));

  const anchor = continued?.anchor ?? startingAnchor(fresh, edges, older, regions, context, geometry);
  const steps = growthSteps(geometry, direction);
  const toWorld = (spot: GrowthSpot): Point => direction === "TB"
    ? { x: anchor.x + spot.slot * steps.slot, y: anchor.y + spot.rank * steps.rank }
    : { x: anchor.x + spot.rank * steps.rank, y: anchor.y + spot.slot * steps.slot };
  const toSpot = (point: Point): GrowthSpot => direction === "TB"
    ? { rank: (point.y - anchor.y) / steps.rank, slot: (point.x - anchor.x) / steps.slot }
    : { rank: (point.x - anchor.x) / steps.rank, slot: (point.y - anchor.y) / steps.slot };

  const previousSpots = new Map<string, GrowthNode>(members.map((node) => [node.note, { rank: node.rank, slot: node.slot, fixed: node.fixed }]));
  const olderKeys = [
    ...edges.flatMap(({ from, to }) => [from, to]),
    ...[...regions.values()].flatMap((region) => [...region.members])
  ];
  for (const key of olderKeys) {
    const node = older(key);
    const point = node && position(node);
    if (point && !previousSpots.has(key)) previousSpots.set(key, { ...toSpot(point), fixed: true });
  }
  const added = fresh.map((node, index) => {
    if (node.x !== undefined && node.y !== undefined) return { key: node.note, fixed: toSpot({ x: node.x, y: node.y }) };
    const peers = [...(regionOf(node.note)?.members ?? [])].filter((key) => key !== node.note);
    const linked = edges.some((edge) => (edge.from === node.note || edge.to === node.note) && previousSpots.has(edge.from === node.note ? edge.to : edge.from));
    const first = members.length === 0 && index === 0 && !linked && !peers.some((key) => previousSpots.has(key));
    return first ? { key: node.note, fixed: { rank: 0, slot: 0 } } : { key: node.note, peers };
  });

  const statics = staticNodes(canvas, (node) => members.some((own) => noteMatches(identity(node), own.note)) || removes(intent, String(node.id ?? ""), canvas));
  const annotations = [...canvas.excerpts.flatMap(textBox), ...canvas.marks.filter((mark) => mark.kind !== "strokes").flatMap(textBox)];
  const shapeOf = (key: string): Geometry => {
    const placed = fresh.find(node => node.note === key);
    const existing = older(key) ?? canvas.find(key);
    const shape = nodeShape(geometry, placed, existing);
    if (!placed || placed.appearancePicture || (placed.appearance && placed.appearance !== "card")) return shape;
    const size = noteCardSize(placed.note.split("/").pop()!.replace(/\.md$/i, ""), placed.detail, placed.fontSize);
    return { ...shape, nodeWidth: size.width, nodeHeight: size.height };
  };
  const nodeBox = (point: Point, key: string): WorldBox => centered(point, shapeOf(key).nodeWidth, shapeOf(key).nodeHeight);
  const lanes = annotationLanes(intent, canvas, tracked, direction, shapeOf);
  const regionBox = (region: Region, placed: ReadonlyMap<string, GrowthNode>, candidate?: { key: string; spot: GrowthSpot }): WorldBox | undefined => {
    const boxes = [...region.members].flatMap((key) => {
      const spot = candidate?.key === key ? candidate.spot : placed.get(key);
      const node = older(key);
      const point = spot ? toWorld(spot) : node && position(node);
      const box = spot ? nodeBox(toWorld(spot), key) : node && contextNodeBox(node);
      if (!box || !point) return [];
      return [box, ...lanes.planned(key, point), ...lanes.shown(key)].map((item) => inflate(item, padding));
    });
    return union([...(region.drawn || !region.base ? [] : [region.base]), ...boxes]);
  };
  const staticLanes = statics.flatMap((item) => lanes.planned(item.key, { x: (item.box.minX + item.box.maxX) / 2, y: (item.box.minY + item.box.maxY) / 2 }));
  const taken = (spot: GrowthSpot, key: string, placed: ReadonlyMap<string, GrowthNode>): boolean => {
    const point = toWorld(spot);
    const box = nodeBox(point, key);
    const lane = lanes.planned(key, point);
    const placedOthers = [...placed].filter(([other]) => other !== key);
    const occupied = [
      ...statics.filter((item) => item.key !== key).map((item) => item.box),
      ...placedOthers.map(([otherKey, other]) => nodeBox(toWorld(other), otherKey))
    ];
    if (occupied.some((other) => overlaps(box, other)) || annotations.some((other) => overlaps(box, other))) return true;
    if (lane.some((item) => occupied.some((other) => overlaps(item, other)))) return true;
    const otherLanes = [...staticLanes, ...placedOthers.flatMap(([other, at]) => lanes.planned(other, toWorld(at)))];
    if (otherLanes.some((other) => overlaps(box, other))) return true;
    const own = regionOf(key);
    const others = [...regions.values()].filter((region) => region !== own).flatMap((region) => regionBox(region, placed) ?? []);
    if (!own) return others.some((other) => overlaps(inflate(box, 2 * padding), other) || lane.some((item) => overlaps(item, other)));
    const grownBox = regionBox(own, placed, { key, spot })!;
    if (others.some((other) => overlaps(inflate(grownBox, padding / 2), other))) return true;
    const outsiders = [
      ...statics.filter((item) => !own.members.has(item.key)).map((item) => item.box),
      ...placedOthers.filter(([other]) => !own.members.has(other)).map(([otherKey, other]) => nodeBox(toWorld(other), otherKey))
    ];
    return outsiders.some((other) => overlaps(grownBox, other));
  };
  const drawnEdges = graphEdges(intent, canvas, tracked, false, true);
  const bends = appBends(canvas);
  const boxOf = (key: string, placed: ReadonlyMap<string, GrowthNode>): WorldBox | undefined => {
    const spot = placed.get(key);
    if (spot) return nodeBox(toWorld(spot), key);
    const node = older(key);
    return node && contextNodeBox(node);
  };
  const otherLinks = (key: string, placed: ReadonlyMap<string, GrowthNode>): DrawnLink[] => drawnEdges.flatMap((edge) => {
    if (edge.from === key || edge.to === key || edge.from === edge.to) return [];
    const source = boxOf(edge.from, placed);
    const target = boxOf(edge.to, placed);
    return source && target ? [drawnLink([edge.from, edge.to], source, target, edge.label, edge.fontSize, edge.bend, edge.labelOffset)] : [];
  });
  const problems = (spot: GrowthSpot, key: string, placed: ReadonlyMap<string, GrowthNode>): number => {
    const box = nodeBox(toWorld(spot), key);
    const lane = lanes.planned(key, toWorld(spot));
    const links = otherLinks(key, placed);
    const covered = (clearOfLinks(key, box, links) ? 0 : 1) + lane.filter((item) => !clearOfLinks(`lane:${key}`, item, links)).length;
    const blocks = [
      ...statics.filter((item) => item.key !== key),
      ...[...placed].filter(([other]) => other !== key).map(([other, at]) => ({ key: other, box: nodeBox(toWorld(at), other) })),
      ...annotations.map((item) => ({ key: "annotation", box: item })),
      ...staticLanes.map((item) => ({ key: "lane", box: item })),
      ...[...placed].filter(([other]) => other !== key).flatMap(([other, at]) => lanes.planned(other, toWorld(at)).map((item) => ({ key: `lane:${other}`, box: item }))),
      ...lane.map((item) => ({ key: `lane:${key}`, box: item }))
    ];
    const labels = links.flatMap((link) => link.label ?? []);
    const own = drawnEdges.flatMap((edge) => {
      if (edge.from === edge.to || (edge.from !== key && edge.to !== key)) return [];
      const other = edge.from === key ? edge.to : edge.from;
      const otherBox = boxOf(other, placed);
      if (!otherBox) return [];
      const ends: [WorldBox, WorldBox] = edge.from === key ? [box, otherBox] : [otherBox, box];
      return [{ edge, link: drawnLink([edge.from, edge.to], ends[0], ends[1], edge.label, edge.fontSize), ends }];
    });
    return covered + own.filter(({ edge, link, ends }, index) => {
      const others = [...labels, ...own.filter((_item, other) => other !== index).flatMap((item) => item.link.label ?? [])];
      return bends ? !readableBend(link.ends, ends, edge.label, edge.fontSize, blocks, others) : !linkReads(link, ends, blocks, others);
    }).length;
  };
  const crowded = new Set<string>();
  const intentEdges = graphEdges(intent, canvas, tracked, true);
  let grown: Map<string, GrowthNode>;
  try {
    grown = growLayout(previousSpots, added, edges, intentEdges, taken, { problems, crowded });
  } catch (error) {
    if (!(error instanceof GrowthBlocked)) throw error;
    const region = regionOf(error.key);
    throw new EnsoError("region_blocked", region ? `Region '${region.title}' has no room for '${error.key}'` : `No free spot for '${error.key}'`, {
      path: "nodes", expected: "a spot that covers no Node outside the Region",
      hint: region ? "Make the Region bigger, move what blocks it, or place the Node in another Region" : "Give the Node x and y"
    });
  }

  const placed: string[] = [];
  const moved: string[] = [];
  const nextMembers: GrowthMember[] = [];
  const nodes: CanvasIntent["nodes"] = intent.nodes.map((node) => {
    if (node.kind !== "note" || node.mode !== "place") return node;
    const { in: _in, ...plain } = node;
    if (!fresh.includes(node)) return plain;
    const spot = grown.get(node.note)!;
    const point = node.x !== undefined && node.y !== undefined ? { x: node.x, y: node.y } : toWorld(spot);
    placed.push(node.note);
    const region = regionOf(node.note)?.title;
    nextMembers.push({ note: node.note, ...spot, fixed: node.x !== undefined || spot.fixed, ...point, ...(region ? { region } : {}) });
    return { ...plain, ...point };
  });
  for (const node of members) {
    const spot = grown.get(node.note)!;
    const point = toWorld(spot);
    if (Math.abs(point.x - node.x) > MOVE_TOLERANCE || Math.abs(point.y - node.y) > MOVE_TOLERANCE) {
      if (!intent.nodes.some((item) => "selector" in item && sameNote(node.note, item.selector, canvas))) {
        nodes.push({ kind: "note", mode: "update", selector: node.note, x: point.x, y: point.y });
        moved.push(node.note);
      }
      nextMembers.push({ ...node, ...spot, ...point });
    } else {
      nextMembers.push({ ...node, ...spot });
    }
  }

  const growth: Growth = {
    canvasID, startedAt: continued?.startedAt ?? now, lastWriteAt: now, direction, symbols, anchor, nodes: nextMembers, regions: []
  };
  let tidy: GrowthReport["tidy"];
  const annotationUpdates: Pick<CanvasIntent, "excerpts" | "marks"> = { excerpts: [], marks: [] };
  if (intent.tidy) {
    const result = tidyGrowth(growth, edges, canvas, regions);
    tidy = result.report;
    for (const move of result.annotationMoves) {
      const list = move.kind === "excerpt" ? intent.excerpts : intent.marks;
      if (list.some((item) => item.mode !== "create" && item.id.toLowerCase() === move.id.toLowerCase())) continue;
      if (move.kind === "excerpt") annotationUpdates.excerpts.push({ mode: "update", id: move.id, x: move.x, y: move.y });
      else annotationUpdates.marks.push({ mode: "update", id: move.id, x: move.x, y: move.y });
    }
    for (const [note, point] of result.moves) {
      const existing = nodes.findIndex((node) => (node.mode === "place" && node.note === note) || ("selector" in node && node.selector === note));
      if (existing >= 0) nodes[existing] = { ...nodes[existing], ...point } as CanvasIntent["nodes"][number];
      else nodes.push({ kind: "note", mode: "update", selector: note, ...point });
      if (!moved.includes(note) && !placed.includes(note)) moved.push(note);
      growth.nodes = growth.nodes.map((node) => node.note === note ? { ...node, ...point } : node);
    }
  }

  for (const region of regions.values()) if (moved.some((note) => region.members.has(note))) region.touched = true;
  const finalSpots = new Map(growth.nodes.map((node) => [node.note, { ...toSpot(node), fixed: node.fixed }]));
  const { primitives, written, report: regionReport } = regionWrites(intent, regions, (region) => regionBox(region, finalSpots), geometry.clusterFillOpacity, continued?.regions ?? []);
  growth.regions = written;
  const filled = bendLinks(placeAnnotations({ ...intent, nodes, primitives: [...intent.primitives, ...primitives], regions: [], excerpts: [...intent.excerpts, ...annotationUpdates.excerpts], marks: [...intent.marks, ...annotationUpdates.marks] }, canvas, direction, growth), canvas, growth);
  const report: GrowthReport = {
    status: intent.tidy ? "ended" : continued ? "continued" : "started",
    ...(intent.tidy ? { endedBecause: "tidy" as const } : ended && !continued ? { endedBecause: ended } : {}),
    placed,
    moved,
    ...(crowded.size > 0 ? { crowded: [...crowded] } : {}),
    regions: regionReport,
    ...(tidy ? { tidy } : {})
  };
  return { intent: filled, growth: intent.tidy ? undefined : growth, report };
}

type Canvas = {
  nodes: Item[];
  links: Item[];
  excerpts: Item[];
  marks: Item[];
  groups: Item[];
  find: (selector: string) => Item | undefined;
};

function readCanvas(context: unknown, changes: CanvasIntent["nodes"] = []): Canvas {
  const data = contextObject(context) ?? {};
  const nodes = readArray(data, "nodes");
  const find = (selector: string) => {
    const found = nodes.filter((node) => noteMatches(identity(node), selector));
    return found.length === 1 ? found[0] : undefined;
  };
  for (const change of changes) {
    if (change.kind !== "note" || change.mode === "remove" || (change.width === undefined && change.titleWidth === undefined)) continue;
    const node = find(change.mode === "place" ? change.note : change.selector);
    const box = node && contextNodeBox(node);
    if (!node || !box) continue;
    const picture = contextObject(node.pictureSize);
    const oldWidth = typeof picture?.width === "number" ? picture.width : box.maxX - box.minX;
    const pictureWidth = change.width ?? oldWidth;
    const titleWidth = change.titleWidth === undefined ? node.titleWidth : change.titleWidth;
    const width = Math.max(pictureWidth, typeof titleWidth === "number" ? titleWidth : 0);
    const oldHeight = typeof picture?.height === "number" ? picture.height : 0;
    const pictureHeight = oldWidth > 0 ? oldHeight * pictureWidth / oldWidth : oldHeight;
    const height = box.maxY - box.minY - oldHeight + pictureHeight;
    const x = (box.minX + box.maxX - width) / 2;
    const y = (box.minY + box.maxY - height) / 2;
    nodes[nodes.indexOf(node)] = {
      ...node, bounds: { x, y, width, height }, titleWidth,
      pictureSize: { width: pictureWidth, height: pictureHeight }
    };
  }
  return {
    nodes, find,
    links: readArray(data, "links"),
    excerpts: readArray(data, "excerpts"),
    marks: readArray(data, "marks"),
    groups: readArray(data, "diagramPrimitives").filter((primitive) => primitive.kind === "group")
  };
}

function identity(node: Item): { id?: string; title?: string; displayTitle?: string; ref?: string } {
  const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
  return { id: text(node.id), title: text(node.title), displayTitle: text(node.displayTitle), ref: text(node.ref) };
}

/** Two selectors name the same Note when they match the same Node on the Canvas, or each other's file. */
function sameNote(a: string, b: string, canvas: Canvas): boolean {
  if (noteMatches({ ref: a }, b) || noteMatches({ ref: b }, a)) return true;
  const node = canvas.find(a);
  return node !== undefined && noteMatches(identity(node), b);
}

function removes(intent: CanvasIntent, note: string, canvas: Canvas): boolean {
  return intent.nodes.some((node) => node.mode === "remove" && sameNote(note, node.selector, canvas));
}

/**
 * The growth continues on the same Canvas while writes keep coming and nobody moves its Nodes
 * or reshapes its Regions. A Node or Region the Canvas no longer holds leaves the growth.
 */
function continueGrowth(previous: Growth | undefined, canvas: Canvas, canvasID: string, now: number): { growth?: Growth; ended?: GrowthEnd } {
  if (!previous) return {};
  if (previous.canvasID !== canvasID) return { ended: "canvas" };
  if (now - previous.lastWriteAt > GROWTH_QUIET_MS) return { ended: "quiet" };
  const nodes: GrowthMember[] = [];
  for (const node of previous.nodes) {
    const found = canvas.find(node.note);
    if (!found) continue;
    const point = position(found);
    if (point && (Math.abs(point.x - node.x) > MOVE_TOLERANCE || Math.abs(point.y - node.y) > MOVE_TOLERANCE)) return { ended: "moved" };
    nodes.push(node);
  }
  const regions: GrowthRegion[] = [];
  for (const region of previous.regions ?? []) {
    const found = canvas.groups.filter((group) => group.title === region.title);
    if (found.length !== 1) continue;
    const box = boundsBox(found[0].bounds);
    if (box && !sameBox(box, region.box)) return { ended: "moved" };
    regions.push(region);
  }
  return { growth: { ...previous, nodes, regions } };
}

/**
 * Every Region this write touches: those the intent declares or places a Node in, those the
 * growth drew, and every other Region on the Canvas so new Nodes stay clear of it. A Region's
 * members are the growth Nodes placed in it plus every Node whose box overlaps its box, since
 * membership is spatial.
 */
function collectRegions(intent: CanvasIntent, canvas: Canvas, growth: Growth | undefined, members: GrowthMember[], fresh: Array<{ note: string; in?: string }>): Map<string, Region> {
  const regions = new Map<string, Region>();
  const fromGroup = (group: Item): Region => {
    const title = typeof group.title === "string" ? group.title : "";
    const key = typeof group.id === "string" ? group.id : title;
    const existing = regions.get(key);
    if (existing) return existing;
    const drawn = growth?.regions.some((region) => region.drawn && region.title === title) ?? false;
    const region: Region = { title, id: typeof group.id === "string" ? group.id : undefined, base: boundsBox(group.bounds), drawn, declared: false, touched: false, members: new Set() };
    regions.set(key, region);
    return region;
  };
  for (const group of canvas.groups) fromGroup(group);
  const resolve = (selector: string): Region => {
    const byId = canvas.groups.filter((group) => typeof group.id === "string" && group.id.toLowerCase() === selector.toLowerCase());
    const found = byId.length > 0 ? byId : canvas.groups.filter((group) => group.title === selector);
    if (found.length > 1) {
      throw new EnsoError("ambiguous_selector", `${found.length} Regions are titled '${selector}'`, {
        path: "regions", regions: found.map((group) => group.id), expected: "one Region", hint: "Name the Region by its id"
      });
    }
    if (found.length === 1) return fromGroup(found[0]);
    const pending = regions.get(selector);
    if (pending) return pending;
    if (UUID.test(selector)) {
      throw new EnsoError("missing_selector", `No Region has the id '${selector}'`, { path: "regions", expected: "a Region title or id", hint: "Inspect the Canvas and use a Region's id, or name a new Region by title" });
    }
    const region: Region = { title: selector, drawn: true, declared: false, touched: false, members: new Set() };
    regions.set(selector, region);
    return region;
  };
  for (const declared of intent.regions) {
    const region = resolve(declared.title);
    region.declared = true;
    region.touched = true;
    if (declared.color !== undefined) region.color = declared.color;
  }
  for (const node of fresh) {
    if (node.in === undefined) continue;
    const region = resolve(node.in);
    region.members.add(node.note);
    region.touched = true;
  }
  for (const node of growth?.nodes ?? []) {
    if (node.region === undefined || !removes(intent, node.note, canvas)) continue;
    const region = [...regions.values()].find((candidate) => candidate.title === node.region);
    if (region) region.touched = true;
  }
  for (const member of members) {
    if (member.region === undefined) continue;
    [...regions.values()].find((candidate) => candidate.title === member.region)?.members.add(member.note);
  }
  for (const region of regions.values()) {
    if (!region.base || region.drawn) continue;
    for (const node of canvas.nodes) {
      const box = contextNodeBox(node);
      if (!box || !overlaps(box, region.base) || typeof node.id !== "string") continue;
      if (removes(intent, node.id, canvas)) {
        region.touched = true;
        continue;
      }
      const own = members.find((member) => noteMatches(identity(node), member.note));
      region.members.add(own ? own.note : OLDER + node.id);
    }
  }
  return regions;
}

/**
 * The Region writes that follow the Nodes, for the Regions this write touches. A Region it
 * leaves alone keeps its box and its record. A new Region is created around its members, a
 * Region whose box changed is updated in place, and a Region this growth drew with no members
 * left is removed. A Region that began before the growth only ever grows.
 */
function regionWrites(intent: CanvasIntent, regions: Map<string, Region>, boxOf: (region: Region) => WorldBox | undefined, fillOpacity: number, recorded: GrowthRegion[]): {
  primitives: CanvasIntent["primitives"]; written: GrowthRegion[]; report: GrowthReport["regions"];
} {
  const primitives: CanvasIntent["primitives"] = [];
  const written: GrowthRegion[] = [];
  const report: GrowthReport["regions"] = { drawn: [], resized: [], removed: [] };
  const claimed = new Set(intent.primitives.flatMap((primitive) => primitive.mode === "create" ? [] : [primitive.id.toLowerCase()]));
  for (const region of regions.values()) {
    if (region.id !== undefined && claimed.has(region.id.toLowerCase())) continue;
    if (!region.touched) {
      written.push(...recorded.filter((record) => record.title === region.title));
      continue;
    }
    const box = region.members.size > 0 ? boxOf(region) : undefined;
    const color = region.color === undefined ? {} : { color: region.color };
    if (!box) {
      if (region.drawn && region.id !== undefined) {
        primitives.push({ kind: "region", mode: "remove", id: region.id });
        report.removed.push(region.title);
      } else if (region.declared && region.id !== undefined && region.color !== undefined) {
        primitives.push({ kind: "region", mode: "update", id: region.id, ...color });
      }
      continue;
    }
    const geometry = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, width: box.maxX - box.minX, height: box.maxY - box.minY };
    if (region.id === undefined) {
      primitives.push({ kind: "region", mode: "create", ...geometry, title: region.title, fillOpacity, ...color });
      report.drawn.push(region.title);
    } else if (!region.base || !sameBox(box, region.base)) {
      primitives.push({ kind: "region", mode: "update", id: region.id, ...geometry, ...color });
      report.resized.push(region.title);
    } else if (region.declared && region.color !== undefined) {
      primitives.push({ kind: "region", mode: "update", id: region.id, ...color });
    }
    written.push({ title: region.title, drawn: region.drawn, box });
  }
  return { primitives, written, report };
}

/**
 * Every Link the growth layout sees: Links on the Canvas between Nodes it tracks, and the
 * Links this intent creates, each with the label the app draws on it. A Node from before the
 * growth appears as an older key. Links between two older Nodes stay out unless `keepOlder`.
 */
function graphEdges(intent: CanvasIntent, canvas: Canvas, tracked: (selector: string) => string | undefined, createdOnly = false, keepOlder = false): LabelledEdge[] {
  const key = (selector: string): string | undefined => {
    const own = tracked(selector);
    if (own !== undefined) return own;
    const node = canvas.find(selector);
    return typeof node?.id === "string" ? OLDER + node.id : undefined;
  };
  const byId = (id: unknown): string | undefined => {
    const node = canvas.nodes.find((item) => typeof id === "string" && typeof item.id === "string" && item.id.toLowerCase() === id.toLowerCase());
    return node && typeof node.id === "string" ? key(node.id) : undefined;
  };
  const removed = new Set(intent.links.flatMap((link) => link.mode === "remove" ? [link.id.toLowerCase()] : []));
  const existing = createdOnly ? [] : canvas.links.flatMap((link) => {
    if (typeof link.id === "string" && removed.has(link.id.toLowerCase())) return [];
    const from = byId(link.sourceNodeID);
    const to = byId(link.targetNodeID);
    const label = typeof link.displayLabel === "string" ? link.displayLabel : typeof link.label === "string" ? link.label : undefined;
    return from && to ? [{ from, to, label, fontSize: typeof link.labelFontSize === "number" ? link.labelFontSize : undefined, bend: pointOf(link.bend), labelOffset: pointOf(link.labelOffset) }] : [];
  });
  const created = intent.links.flatMap((link) => {
    if (link.mode !== "create") return [];
    const from = key(link.source);
    const to = key(link.target);
    return from && to ? [{ from, to, label: link.label ?? undefined, fontSize: link.labelFontSize }] : [];
  });
  return [...existing, ...created].filter((edge) => keepOlder || !(edge.from.startsWith(OLDER) && edge.to.startsWith(OLDER)));
}

/**
 * Where a new growth's first Node goes: on the older Node it links to, else beside the older
 * members of its Region, else the empty-Canvas home, else beside what the Canvas holds.
 */
function startingAnchor(fresh: Array<{ note: string; x?: number; y?: number }>, edges: GrowthEdge[], older: (key: string) => Item | undefined, regions: Map<string, Region>, context: unknown, geometry: Geometry): Point {
  const first = fresh[0];
  if (first?.x !== undefined && first.y !== undefined) return { x: first.x, y: first.y };
  if (first) {
    const neighbour = edges.flatMap((edge) => edge.from === first.note ? [edge.to] : edge.to === first.note ? [edge.from] : []).map(older).find((node) => node && position(node));
    if (neighbour) return position(neighbour)!;
    const region = [...regions.values()].find((candidate) => candidate.members.has(first.note));
    const peer = [...(region?.members ?? [])].map(older).find((node) => node && position(node));
    if (peer) return position(peer)!;
    if (region?.base) return { x: (region.base.minX + region.base.maxX) / 2, y: (region.base.minY + region.base.maxY) / 2 };
  }
  const offset = centeringOffset(centered({ x: 0, y: 0 }, geometry.nodeWidth, geometry.nodeHeight), existingContent(context));
  return existingContent(context) === undefined ? { ...CANVAS_WORLD_HOME } : { x: offset.dx, y: offset.dy };
}

/** Nodes outside the growth, keyed the way Region members are, each with its box. */
function staticNodes(canvas: Canvas, skip: (node: Item) => boolean): Array<{ key: string; box: WorldBox }> {
  return canvas.nodes.filter((node) => !skip(node)).flatMap((node) => {
    const box = contextNodeBox(node);
    return box ? [{ key: OLDER + String(node.id ?? ""), box }] : [];
  });
}

function tidyGrowth(growth: Growth, edges: GrowthEdge[], canvas: Canvas, regions: Map<string, Region>): { moves: Array<[string, Point]>; annotationMoves: AnnotationMove[]; report: NonNullable<GrowthReport["tidy"]> } {
  const members = growth.nodes.filter((node) => !node.fixed || (node.rank === 0 && node.slot === 0));
  const titles = new Set(members.map((node) => node.note));
  const inner = edges.filter((edge) => titles.has(edge.from) && titles.has(edge.to) && edge.from !== edge.to).map(({ from, to }) => ({ from, to }));
  const unique = inner.filter((edge, index) => inner.findIndex((other) => [other.from, other.to].sort().join("\u0000") === [edge.from, edge.to].sort().join("\u0000")) === index);
  const unchanged = { moves: [], annotationMoves: [], report: { applied: false, crossingsBefore: 0, crossingsAfter: 0 } };
  if (members.length < 2) return unchanged;
  const clusters = [...regions.values()]
    .filter((region) => region.drawn && region.members.size > 0 && [...region.members].every((key) => titles.has(key)))
    .map((region) => ({ name: region.title, members: [...region.members] }));
  const spec = canvasSpecFromObject({
    canvas: "growth",
    direction: growth.direction,
    members: members.map((node) => {
      const appearance = canvas.find(node.note)?.appearance;
      return typeof appearance === "string" ? { title: node.note, appearance } : node.note;
    }),
    edges: unique,
    clusters
  });
  const layout = computeCanvasLayout(spec);
  const anchor = layout.nodes.find((node) => node.title === members[0].note)!;
  const dx = members[0].x - anchor.x;
  const dy = members[0].y - anchor.y;
  const tidied = layout.nodes.map((node) => ({ title: node.title, x: node.x + dx, y: node.y + dy }));
  const crossingsBefore = linkCrossings(spec, { nodes: members.map((node) => ({ title: node.note, x: node.x, y: node.y })) }).length;
  const crossingsAfter = linkCrossings(spec, { nodes: tidied }).length;
  const shifts = new Map<string, Point>();
  for (const node of tidied) {
    const current = members.find((member) => member.note === node.title)!;
    const id = canvas.find(node.title)?.id;
    if (typeof id === "string") shifts.set(id.toLowerCase(), { x: node.x - current.x, y: node.y - current.y });
  }
  const unreadableBefore = unreadableCount(sceneOf(canvas, new Map()));
  const unreadableAfter = unreadableCount(sceneOf(canvas, shifts));
  const report = { crossingsBefore, crossingsAfter, unreadableBefore, unreadableAfter };
  if (unreadableAfter > unreadableBefore || (unreadableAfter === unreadableBefore && crossingsAfter >= crossingsBefore)) {
    return { moves: [], annotationMoves: [], report: { applied: false, ...report, crossingsAfter: crossingsBefore, unreadableAfter: unreadableBefore } };
  }
  const moves = tidied.flatMap((node): Array<[string, Point]> => {
    const current = members.find((member) => member.note === node.title)!;
    return Math.abs(current.x - node.x) > MOVE_TOLERANCE || Math.abs(current.y - node.y) > MOVE_TOLERANCE ? [[node.title, { x: node.x, y: node.y }]] : [];
  });
  return { moves, annotationMoves: annotationMoves(canvas, shifts), report: { applied: true, ...report } };
}

type AnnotationMove = { kind: "excerpt" | "mark"; id: string; x: number; y: number };

function ownerOf(item: Item): string | undefined {
  if (typeof item.linkedNodeID === "string") return item.linkedNodeID.toLowerCase();
  const connected = Array.isArray(item.connectedNodeIDs) ? item.connectedNodeIDs.find((id): id is string => typeof id === "string") : undefined;
  return connected?.toLowerCase();
}

function shifted(box: WorldBox, shift: Point | undefined): WorldBox {
  return shift ? { minX: box.minX + shift.x, minY: box.minY + shift.y, maxX: box.maxX + shift.x, maxY: box.maxY + shift.y } : box;
}

function sceneOf(canvas: Canvas, shifts: Map<string, Point>): Scene {
  const shiftOf = (id: unknown): Point | undefined => typeof id === "string" ? shifts.get(id.toLowerCase()) : undefined;
  const cards = canvas.nodes.flatMap((node) => {
    const box = contextNodeBox(node);
    return box && typeof node.id === "string" ? [{ key: node.id.toLowerCase(), box: shifted(box, shiftOf(node.id)) }] : [];
  });
  const annotations = [...canvas.excerpts, ...canvas.marks.filter((mark) => mark.kind !== "strokes")].flatMap((item) => textBox(item).map((box) => shifted(box, shiftOf(ownerOf(item)))));
  const links = canvas.links.flatMap((link) => typeof link.sourceNodeID === "string" && typeof link.targetNodeID === "string"
    ? [{ ends: [link.sourceNodeID.toLowerCase(), link.targetNodeID.toLowerCase()] as [string, string], label: typeof link.displayLabel === "string" ? link.displayLabel : typeof link.label === "string" ? link.label : undefined, fontSize: typeof link.labelFontSize === "number" ? link.labelFontSize : undefined }]
    : []);
  return { cards, annotations, links };
}

function annotationMoves(canvas: Canvas, shifts: Map<string, Point>): AnnotationMove[] {
  const moves = (items: Item[], kind: AnnotationMove["kind"]) => items.flatMap((item): AnnotationMove[] => {
    const owner = ownerOf(item);
    const shift = owner === undefined ? undefined : shifts.get(owner);
    const box = textBox(item)[0];
    if (!shift || !box || typeof item.id !== "string" || (Math.abs(shift.x) <= MOVE_TOLERANCE && Math.abs(shift.y) <= MOVE_TOLERANCE)) return [];
    return [{ kind, id: item.id, x: box.minX + shift.x, y: box.minY + shift.y }];
  });
  return [...moves(canvas.excerpts, "excerpt"), ...moves(canvas.marks.filter((mark) => mark.kind !== "strokes"), "mark")];
}

function placeAnnotations(intent: CanvasIntent, canvas: Canvas, direction: Direction, growth: Growth | undefined): CanvasIntent {
  const needs = intent.excerpts.some((excerpt) => excerpt.mode === "create" && excerpt.x === undefined)
    || intent.marks.some((mark) => mark.mode === "create" && mark.x === undefined);
  if (!needs) return intent;
  const nodeAt = nodeLocator(intent, canvas, growth);
  const items = new Map<string, { node: { point: Point; geometry: Geometry }; items: LaneItem[] }>();
  const queue = (selector: string, item: LaneItem): void => {
    const node = nodeAt(selector);
    if (!node) throw laneError(selector);
    const key = `${node.point.x},${node.point.y}`;
    items.set(key, { node, items: [...(items.get(key)?.items ?? []), item] });
  };
  for (const excerpt of intent.excerpts) if (excerpt.mode === "create" && excerpt.x === undefined) queue(excerpt.note, { text: excerpt.text, width: excerpt.width });
  for (const mark of intent.marks) if (mark.mode === "create" && mark.x === undefined && mark.connect?.length) queue(mark.connect[0], { text: mark.text, width: mark.width, fontSize: mark.fontSize });

  const scene = drawingAfter(intent, canvas, nodeAt);
  const chosen: WorldBox[] = [];
  const stacks = new Map<string, WorldBox[]>();
  for (const [key, { node, items: stack }] of items) {
    let best: { boxes: WorldBox[]; conflicts: number } | undefined;
    for (const side of laneSides(direction)) {
      const boxes = stackLane(node.point, node.geometry, direction, stack, side);
      const conflicts = boxes.reduce((sum, box) => sum
        + scene.cards.filter((card) => overlaps(card.box, box)).length
        + [...scene.annotations, ...chosen].filter((other) => overlaps(other, box)).length
        + (clearOfLinks("lane", box, scene.drawn) ? 0 : 1), 0);
      if (!best || conflicts < best.conflicts) best = { boxes, conflicts };
      if (conflicts === 0) break;
    }
    chosen.push(...best!.boxes);
    stacks.set(key, [...best!.boxes]);
  }
  const lane = (selector: string, width: number | undefined): { x: number; y: number; width: number } => {
    const node = nodeAt(selector)!;
    const box = stacks.get(`${node.point.x},${node.point.y}`)!.shift()!;
    return { x: box.minX, y: box.minY, width: width ?? box.maxX - box.minX };
  };
  const excerpts = intent.excerpts.map((excerpt) => excerpt.mode === "create" && excerpt.x === undefined ? { ...excerpt, ...lane(excerpt.note, excerpt.width) } : excerpt);
  const free = intent.marks.filter((mark) => mark.mode === "create" && mark.x === undefined && !mark.connect?.length);
  const above = stackAbove(free.map((mark) => mark.mode === "create" ? { text: mark.text, width: mark.width, fontSize: mark.fontSize } : { text: "" }), intent, canvas);
  let freeIndex = 0;
  const marks = intent.marks.map((mark) => {
    if (mark.mode !== "create" || mark.x !== undefined) return mark;
    if (mark.connect?.length) return { ...mark, ...lane(mark.connect[0], mark.width) };
    return { ...mark, ...above[freeIndex++] };
  });
  return { ...intent, excerpts, marks };
}

type Located = { point: Point; geometry: Geometry };

function nodeShape(steps: Geometry, change: CanvasIntent["nodes"][number] | undefined, existing: Item | undefined): Geometry {
  const appearance = (change && "appearance" in change ? change.appearance : undefined) ?? existing?.appearance;
  const shape = isSymbolAppearance(typeof appearance === "string" ? appearance : undefined) ? SYMBOL_GEOMETRY : CARD_GEOMETRY;
  const bounds = boundsBox(existing?.bounds);
  if (bounds) return { ...steps, nodeWidth: bounds.maxX - bounds.minX, nodeHeight: bounds.maxY - bounds.minY };
  const picture = change?.mode === "place" && change.appearancePicture ? change : undefined;
  return { ...steps, nodeWidth: Math.max(shape.nodeWidth, picture?.width ?? 0, picture?.titleWidth ?? 0), nodeHeight: shape.nodeHeight };
}

function nodeLocator(intent: CanvasIntent, canvas: Canvas, growth: Growth | undefined): (selector: string) => Located | undefined {
  const steps = growth?.symbols ? SYMBOL_GEOMETRY : CARD_GEOMETRY;
  return (selector) => {
    const placed = intent.nodes.find((node) => (node.mode === "place" && sameNote(node.note, selector, canvas)) || ("selector" in node && sameNote(node.selector, selector, canvas)));
    const own = growth?.nodes.find((node) => sameNote(node.note, selector, canvas));
    const found = canvas.find(selector) ?? (own && canvas.find(own.note));
    const point = placed && "x" in placed && placed.x !== undefined && placed.y !== undefined
      ? { x: placed.x, y: placed.y } : own ?? (found && position(found));
    return point && { point, geometry: nodeShape(steps, placed, found) };
  };
}

type SceneLink = { ends: [string, string]; boxes: [WorldBox, WorldBox]; label?: string; fontSize?: number; bend?: Point; labelOffset?: Point; id?: string; intentIndex?: number; agentBent: boolean };

function drawingAfter(intent: CanvasIntent, canvas: Canvas, nodeAt: (selector: string) => Located | undefined): { cards: Array<{ key: string; box: WorldBox }>; annotations: WorldBox[]; regions: Array<{ title: string; box: WorldBox }>; links: SceneLink[]; drawn: DrawnLink[] } {
  const fresh = intent.nodes.flatMap((node) => node.mode === "place" && canvas.find(node.note) === undefined ? [node.note] : []);
  const keyOf = (selector: string): string => {
    const found = canvas.find(selector);
    if (typeof found?.id === "string") return found.id;
    return fresh.find((note) => sameNote(note, selector, canvas)) ?? selector;
  };
  const cardOf = (selector: string): WorldBox | undefined => {
    const node = nodeAt(selector);
    const found = canvas.find(selector);
    const moved = intent.nodes.some((item) => (item.mode === "place" && sameNote(item.note, selector, canvas)) || ("selector" in item && "x" in item && item.x !== undefined && sameNote(item.selector, selector, canvas)));
    if (found && !moved) return contextNodeBox(found);
    return node && centered(node.point, node.geometry.nodeWidth, node.geometry.nodeHeight);
  };
  const keys = [...canvas.nodes.flatMap((node) => typeof node.id === "string" ? [node.id] : []), ...fresh];
  const cards = keys.flatMap((key) => {
    const box = cardOf(key);
    return box ? [{ key, box }] : [];
  });
  const annotations = [...canvas.excerpts, ...canvas.marks.filter((mark) => mark.kind !== "strokes")].flatMap(textBox);
  const removed = new Set(intent.links.flatMap((link) => link.mode === "remove" ? [link.id.toLowerCase()] : []));
  const updates = new Map(intent.links.flatMap((link) => link.mode === "update" ? [[link.id.toLowerCase(), link] as const] : []));
  const ends = [
    ...canvas.links.flatMap((link) => {
      const id = typeof link.id === "string" ? link.id : undefined;
      if (id && removed.has(id.toLowerCase())) return [];
      const update = id ? updates.get(id.toLowerCase()) : undefined;
      const label = update?.label ?? (typeof link.displayLabel === "string" ? link.displayLabel : typeof link.label === "string" ? link.label : undefined);
      const source = typeof link.sourceNodeID === "string" ? link.sourceNodeID : undefined;
      const target = typeof link.targetNodeID === "string" ? link.targetNodeID : undefined;
      const fontSize = update?.labelFontSize ?? (typeof link.labelFontSize === "number" ? link.labelFontSize : undefined);
      const bend = update?.bend ?? pointOf(link.bend);
      const labelOffset = update?.labelOffset ?? pointOf(link.labelOffset);
      return source && target ? [{ source, target, label, fontSize, bend, labelOffset, id, agentBent: update?.bend !== undefined || update?.labelOffset !== undefined }] : [];
    }),
    ...intent.links.flatMap((link, intentIndex) => link.mode === "create"
      ? [{ source: link.source, target: link.target, label: link.label ?? undefined, fontSize: link.labelFontSize, bend: link.bend, labelOffset: link.labelOffset, intentIndex, agentBent: link.bend !== undefined || link.labelOffset !== undefined }]
      : [])
  ];
  const links = ends.flatMap(({ source, target, ...rest }): SceneLink[] => {
    const from = cardOf(source);
    const to = cardOf(target);
    return from && to && keyOf(source) !== keyOf(target) ? [{ ...rest, ends: [keyOf(source), keyOf(target)], boxes: [from, to] }] : [];
  });
  const drawn = links.map((link) => drawnLink(link.ends, link.boxes[0], link.boxes[1], link.label, link.fontSize, link.bend, link.labelOffset));
  return { cards, annotations, regions: regionsAfter(intent, canvas), links, drawn };
}

function regionsAfter(intent: CanvasIntent, canvas: Canvas): Array<{ title: string; box: WorldBox }> {
  const sized = (primitive: { x?: number; y?: number; width?: number; height?: number }, base?: WorldBox): WorldBox | undefined => {
    const width = primitive.width ?? (base && base.maxX - base.minX);
    const height = primitive.height ?? (base && base.maxY - base.minY);
    const x = primitive.x ?? (base && (base.minX + base.maxX) / 2);
    const y = primitive.y ?? (base && (base.minY + base.maxY) / 2);
    return width !== undefined && height !== undefined && x !== undefined && y !== undefined ? centered({ x, y }, width, height) : undefined;
  };
  const changes = new Map(intent.primitives.flatMap((primitive) => primitive.kind === "region" && primitive.mode !== "create" ? [[primitive.id.toLowerCase(), primitive] as const] : []));
  const existing = canvas.groups.flatMap((group) => {
    const base = boundsBox(group.bounds);
    const change = typeof group.id === "string" ? changes.get(group.id.toLowerCase()) : undefined;
    if (!base || change?.mode === "remove") return [];
    const box = change ? sized(change, base) : base;
    const title = change && "title" in change && typeof change.title === "string" ? change.title : typeof group.title === "string" ? group.title : "";
    return box ? [{ title, box }] : [];
  });
  const created = intent.primitives.flatMap((primitive) => {
    if (primitive.kind !== "region" || primitive.mode !== "create") return [];
    const box = sized(primitive);
    return box ? [{ title: primitive.title ?? "", box }] : [];
  });
  return [...existing, ...created];
}

function pointOf(value: unknown): Point | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === "number" && typeof y === "number" ? { x, y } : undefined;
}

function bendLinks(intent: CanvasIntent, canvas: Canvas, growth: Growth | undefined): CanvasIntent {
  if (!appBends(canvas)) return intent;
  const scene = drawingAfter(intent, canvas, nodeLocator(intent, canvas, growth));
  const placedAnnotations = [...intent.excerpts, ...intent.marks].flatMap((item) => item.mode === "create" && item.x !== undefined && item.y !== undefined
    ? [markWorldBox({ x: item.x, y: item.y, width: item.width, fontSize: "fontSize" in item ? item.fontSize : undefined, text: item.text })]
    : []);
  const moved = new Set(intent.nodes.flatMap((node) => {
    if (!("selector" in node) || !("x" in node) || node.x === undefined) return [];
    const id = canvas.find(node.selector)?.id;
    return typeof id === "string" ? [id] : [];
  }));
  const bends = chooseBends(scene, placedAnnotations, (link) => !link.agentBent, (link) => link.ends.some((end) => moved.has(end)));
  if (bends.size === 0) return intent;
  const links = [...intent.links];
  for (const [index, change] of bends) {
    const link = scene.links[index];
    if (link.intentIndex !== undefined) {
      links[link.intentIndex] = { ...links[link.intentIndex], ...change } as CanvasIntent["links"][number];
      continue;
    }
    if (!link.id) continue;
    const existing = links.findIndex((item) => item.mode === "update" && item.id.toLowerCase() === link.id!.toLowerCase());
    if (existing >= 0) links[existing] = { ...links[existing], ...change } as CanvasIntent["links"][number];
    else links.push({ mode: "update", id: link.id, ...change });
  }
  return { ...intent, links };
}

export function rebendLinks(context: unknown, movedNodeSelectors: string[]): Array<{ type: "link.update"; id: string; bend: Point; labelOffset?: Point }> {
  const canvas = readCanvas(context);
  if (!appBends(canvas)) return [];
  const intent = parseCanvasIntent({ canvas: "current" });
  const scene = drawingAfter(intent, canvas, nodeLocator(intent, canvas, undefined));
  const touched = new Set(movedNodeSelectors.flatMap((selector) => {
    const id = canvas.find(selector)?.id;
    return typeof id === "string" ? [id.toLowerCase()] : [];
  }));
  const movedCards = scene.cards.filter((card) => touched.has(card.key.toLowerCase()));
  const onMoved = (link: SceneLink) => link.ends.some((end) => touched.has(end.toLowerCase()));
  const bends = chooseBends(scene, [], (link, index) => link.id !== undefined
    && (onMoved(link) || movedCards.some((card) => !clearOfLinks(card.key, card.box, [scene.drawn[index]]))), onMoved);
  return [...bends].map(([index, change]) => ({ type: "link.update" as const, id: scene.links[index].id!, ...change }));
}

/**
 * Whether the app bends Links for agents. An app that does reports `bend` on every Link between
 * two Nodes, so a Canvas with such Links shows it. On a Canvas without them, Links stay straight.
 */
function appBends(canvas: Canvas): boolean {
  const between = canvas.links.filter((link) => typeof link.targetNodeID === "string" && link.type !== "excerpt" && link.type !== "mark");
  return between.length > 0 && between.every((link) => pointOf(link.bend) !== undefined);
}

function sameBend(a: Point, b: Point | undefined): boolean {
  return Math.abs(a.x - (b?.x ?? 0)) < 0.5 && Math.abs(a.y - (b?.y ?? 0)) < 0.5;
}

function chooseBends(scene: ReturnType<typeof drawingAfter>, extraAnnotations: WorldBox[], eligible: (link: SceneLink, index: number) => boolean, fresh: (link: SceneLink) => boolean = () => false): Map<number, { bend: Point; labelOffset?: Point }> {
  const titles = scene.regions.flatMap((region) => region.title ? [{ key: "region title", box: regionTitleBox(region.box, region.title) }] : []);
  const blocks = [...scene.cards, ...[...scene.annotations, ...extraAnnotations].map((box) => ({ key: "annotation", box })), ...titles];
  const regions = scene.regions.map((region) => region.box);
  const drawn = [...scene.drawn];
  const bends = new Map<number, { bend: Point; labelOffset?: Point }>();
  scene.links.forEach((link, index) => {
    if (!eligible(link, index)) return;
    const labels = drawn.filter((_other, other) => other !== index).flatMap((other) => other.label ?? []);
    if (!fresh(link) && linkReads(drawn[index], link.boxes, blocks, labels, regions)) return;
    const found = readableBend(link.ends, link.boxes, link.label, link.fontSize, blocks, labels, regions);
    const offsetLabel = link.labelOffset !== undefined && !sameBend({ x: 0, y: 0 }, link.labelOffset);
    if (!found || (fresh(link) && sameBend(found.bend, link.bend) && !offsetLabel)) return;
    drawn[index] = found.link;
    bends.set(index, { bend: found.bend, ...(offsetLabel ? { labelOffset: { x: 0, y: 0 } } : {}) });
  });
  return bends;
}

type LaneSide = "right" | "left" | "below" | "above";

function laneSides(direction: Direction): LaneSide[] {
  return direction === "TB" ? ["right", "left", "below", "above"] : ["below", "above", "right", "left"];
}

function defaultLaneWidth(direction: Direction, geometry: Geometry): number {
  return direction === "TB" ? ANNOTATION_GEOMETRY.width : geometry.colStep - 2 * ANNOTATION_GEOMETRY.gap;
}

/** An Excerpt or Mark waiting for a place in a lane. Only Marks carry a font size. */
type LaneItem = { text: string; width?: number; fontSize?: number };

function stackLane(point: Point, geometry: Geometry, direction: Direction, items: LaneItem[], side: LaneSide = laneSides(direction)[0]): WorldBox[] {
  const boxes: WorldBox[] = [];
  let y = 0;
  for (const { text, width, fontSize } of items) {
    const box = markWorldBox({ x: 0, y, width: width ?? defaultLaneWidth(direction, geometry), text, fontSize });
    boxes.push(box);
    y = box.maxY + ANNOTATION_GEOMETRY.stackGap;
  }
  const height = boxes.length === 0 ? 0 : boxes[boxes.length - 1].maxY;
  const width = Math.max(0, ...boxes.map((box) => box.maxX));
  const reach = ANNOTATION_GEOMETRY.reach;
  const origin = side === "right" ? { x: point.x + geometry.nodeWidth / 2 + reach, y: point.y - geometry.nodeHeight / 2 }
    : side === "left" ? { x: point.x - geometry.nodeWidth / 2 - reach - width, y: point.y - geometry.nodeHeight / 2 }
    : side === "below" ? { x: point.x - geometry.nodeWidth / 2, y: point.y + geometry.nodeHeight / 2 + reach }
    : { x: point.x - geometry.nodeWidth / 2, y: point.y - geometry.nodeHeight / 2 - reach - height };
  return boxes.map((box) => ({ minX: box.minX + origin.x, minY: box.minY + origin.y, maxX: box.maxX + origin.x, maxY: box.maxY + origin.y }));
}

/**
 * The annotation lanes beside growth Nodes: `planned` stacks the Excerpts and connected Marks
 * this intent places without x and y beside a Node at a point, and `shown` is what the Canvas
 * already shows for that Node.
 */
function annotationLanes(intent: CanvasIntent, canvas: Canvas, tracked: (selector: string) => string | undefined, direction: Direction, shapeOf: (key: string) => Geometry): {
  planned: (key: string, point: Point) => WorldBox[]; shown: (key: string) => WorldBox[];
} {
  const keyOf = (selector: string): string | undefined => {
    const own = tracked(selector);
    if (own !== undefined) return own;
    const node = canvas.find(selector);
    return typeof node?.id === "string" ? OLDER + node.id : undefined;
  };
  const items = new Map<string, LaneItem[]>();
  const add = (selector: string, item: LaneItem): void => {
    const key = keyOf(selector);
    if (key !== undefined) items.set(key, [...(items.get(key) ?? []), item]);
  };
  for (const excerpt of intent.excerpts) if (excerpt.mode === "create" && excerpt.x === undefined) add(excerpt.note, { text: excerpt.text, width: excerpt.width });
  for (const mark of intent.marks) if (mark.mode === "create" && mark.x === undefined && mark.connect?.length) add(mark.connect[0], { text: mark.text, width: mark.width, fontSize: mark.fontSize });
  const nodeId = (key: string): string | undefined => {
    if (key.startsWith(OLDER)) return key.slice(OLDER.length);
    const id = canvas.find(key)?.id;
    return typeof id === "string" ? id : undefined;
  };
  const annotates = (item: Item, id: string): boolean => {
    const same = (value: unknown): boolean => typeof value === "string" && value.toLowerCase() === id.toLowerCase();
    return same(item.linkedNodeID) || (Array.isArray(item.connectedNodeIDs) && item.connectedNodeIDs.some(same));
  };
  const texts = [...canvas.excerpts, ...canvas.marks.filter((mark) => mark.kind !== "strokes")];
  return {
    planned: (key, point) => stackLane(point, shapeOf(key), direction, items.get(key) ?? []),
    shown: (key) => {
      const id = nodeId(key);
      return id === undefined ? [] : texts.filter((item) => annotates(item, id)).flatMap(textBox);
    }
  };
}

function stackAbove(items: LaneItem[], intent: CanvasIntent, canvas: Canvas): Array<{ x: number; y: number; width: number }> {
  if (items.length === 0) return [];
  const points = [
    ...intent.nodes.flatMap((node) => "x" in node && node.x !== undefined && node.y !== undefined ? [{ x: node.x, y: node.y }] : []),
    ...canvas.nodes.flatMap((node) => position(node) ?? [])
  ];
  const boxes = points.map((point) => centered(point, CARD_GEOMETRY.nodeWidth, CARD_GEOMETRY.nodeHeight));
  const left = boxes.length === 0 ? CANVAS_WORLD_HOME.x : Math.min(...boxes.map((box) => box.minX));
  const top = boxes.length === 0 ? CANVAS_WORLD_HOME.y : Math.min(...boxes.map((box) => box.minY));
  const sized = items.map(({ text, width, fontSize }) => {
    const wrap = width ?? ANNOTATION_GEOMETRY.canvasWidth;
    const box = markWorldBox({ x: 0, y: 0, width: wrap, text, fontSize });
    return { width: wrap, height: box.maxY - box.minY };
  });
  let y = top - ANNOTATION_GEOMETRY.canvasGap - sized.reduce((total, item) => total + item.height, ANNOTATION_GEOMETRY.stackGap * (sized.length - 1));
  return sized.map(({ width, height }) => {
    const placed = { x: left, y, width };
    y += height + ANNOTATION_GEOMETRY.stackGap;
    return placed;
  });
}

function laneError(selector: string): EnsoError {
  return new EnsoError("missing_selector", `No Node on the Canvas or in this intent matches '${selector}'`, {
    path: "annotations", expected: "a Node the Canvas holds or this intent places", hint: "Place the Node first, or give the Excerpt or Mark x and y"
  });
}

function position(node: Item): Point | undefined {
  const value = node.position;
  if (value && typeof value === "object") {
    const { x, y } = value as { x?: unknown; y?: unknown };
    if (typeof x === "number" && typeof y === "number") return { x, y };
  }
  const bounds = boundsBox(node.bounds);
  return bounds ? { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 } : undefined;
}

function textBox(item: Item): WorldBox[] {
  const bounds = boundsBox(item.bounds);
  if (bounds) return [bounds];
  const value = item.position;
  if (!value || typeof value !== "object") return [];
  const { x, y } = value as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number") return [];
  return [markWorldBox({ x, y, width: typeof item.width === "number" ? item.width : undefined, fontSize: typeof item.fontSize === "number" ? item.fontSize : undefined, text: typeof item.text === "string" ? item.text : undefined })];
}
