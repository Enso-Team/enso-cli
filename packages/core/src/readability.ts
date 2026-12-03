// What the apps draw for a Link, in Canvas world points, and the checks that keep every part of
// a diagram readable. The curve and label follow the Mac's `LinkGeometry.worldCurve` and the
// desktop's `linkEndpoints`, which draw the same curve, so a box clear here is clear on screen.

import { inflate, overlaps, type WorldBox, type WorldPoint } from "./world-box.js";

export type LinkCurve = { source: WorldPoint; control: WorldPoint; target: WorldPoint };

/** The room the apps leave between a Link end and its card: a base gap plus an arrowhead's tail, the same with or without a marker. */
const END_PADDING = 8 + (14 - 8 * 1.2);
const CLOSE_SEPARATION = 0.2;
const ANCHOR_PASSES = 4;
const BISECTION_STEPS = 24;
/** The app's label line height, and its label text measure without a font: a share of an em per character. */
const LABEL_LINE_HEIGHT = 1.2;
const LABEL_EM_PER_CHARACTER = 0.55;
/** The gap the app opens in the Link line around its label at zoom 1. */
const LABEL_GAP = { x: 4, y: 2 } as const;
/** The label font size the app draws when a Link names none. */
export const DEFAULT_LABEL_FONT_SIZE = 14;
export const LABEL_CLEARANCE = 4;
export const SHORTEST_SHAFT = 28;
/** The gap the apps leave before an annotation Link's arrow meets its Excerpt or Mark. */
export const ANNOTATION_END_GAP = 10;
/** How far an annotation sits from its Node so its Link shows a shaft and an arrow. */
export const ANNOTATION_REACH = Math.ceil((2 * END_PADDING + ANNOTATION_END_GAP + SHORTEST_SHAFT) / 4) * 4;
const CURVE_SAMPLES = 48;

/**
 * The curve both apps draw (`solvedCurve` on the Mac, `linkEndpoints` on the desktop): the bent
 * curve passes `bend` beside the straight ends' midpoint, its ends slide around each card toward
 * the bend, and a bend so deep the ends stop facing each other is flattened until they do.
 */
export function linkCurve(source: WorldBox, target: WorldBox, bend: WorldPoint = { x: 0, y: 0 }): LinkCurve {
  const from = center(source);
  const to = center(target);
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const axis = distance > 0.0001 ? { x: (to.x - from.x) / distance, y: (to.y - from.y) / distance } : { x: 0, y: 0 };
  const straightAt = (scale: number) => ({ source: edgePoint(source, to, END_PADDING * scale), target: edgePoint(target, from, END_PADDING * scale) });
  const separation = (ends: { source: WorldPoint; target: WorldPoint }) => (ends.target.x - ends.source.x) * axis.x + (ends.target.y - ends.source.y) * axis.y;
  const available = separation(straightAt(0));
  let scale = 1;
  if (available > 0.0001 && separation(straightAt(1)) < available * CLOSE_SEPARATION) {
    scale = bisect((candidate) => separation(straightAt(candidate)) >= available * CLOSE_SEPARATION);
  }
  const straight = straightAt(scale);
  const bent = bend.x !== 0 || bend.y !== 0;
  const candidate = (share: number): LinkCurve => {
    let start = straight.source;
    let end = straight.target;
    const middle = { x: (start.x + end.x) / 2 + bend.x * share, y: (start.y + end.y) / 2 + bend.y * share };
    if (bent) {
      for (let pass = 0; pass < ANCHOR_PASSES; pass++) {
        const control = controlThrough(start, end, middle);
        if (Math.hypot(control.x - from.x, control.y - from.y) > 0.001) start = edgePoint(source, control, END_PADDING * scale);
        if (Math.hypot(control.x - to.x, control.y - to.y) > 0.001) end = edgePoint(target, control, END_PADDING * scale);
      }
    }
    return { source: start, control: controlThrough(start, end, middle), target: end };
  };
  const reach = Math.min(4, Math.max(0, available) * 0.02);
  const facing = (curve: LinkCurve): boolean => {
    const nearSides = (curve.source.x - from.x) * axis.x + (curve.source.y - from.y) * axis.y >= 0
      && (curve.target.x - to.x) * axis.x + (curve.target.y - to.y) * axis.y <= 0;
    if (!nearSides) return false;
    const sourceFacing = (curve.control.x - curve.source.x) * (curve.source.x - from.x) + (curve.control.y - curve.source.y) * (curve.source.y - from.y);
    const inward = { x: to.x - curve.target.x, y: to.y - curve.target.y };
    const targetFacing = (curve.target.x - curve.control.x) * inward.x + (curve.target.y - curve.control.y) * inward.y;
    return sourceFacing > Math.hypot(curve.source.x - from.x, curve.source.y - from.y) * reach && targetFacing > Math.hypot(inward.x, inward.y) * reach;
  };
  const requested = candidate(1);
  if (facing(requested)) return requested;
  return candidate(bisect((share) => facing(candidate(share))));
}

/** The largest share in [0, 1] that `holds`, for a test that holds below some share and fails above it. */
function bisect(holds: (share: number) => boolean): number {
  let lower = 0;
  let upper = 1;
  for (let step = 0; step < BISECTION_STEPS; step++) {
    const share = (lower + upper) / 2;
    if (holds(share)) lower = share;
    else upper = share;
  }
  return lower;
}

export function labelBox(curve: LinkCurve, label: string, fontSize = DEFAULT_LABEL_FONT_SIZE, offset: WorldPoint = { x: 0, y: 0 }): WorldBox {
  const middle = quadratic(curve.source, curve.control, curve.target, 0.5);
  const width = label.length * fontSize * LABEL_EM_PER_CHARACTER;
  const height = fontSize * LABEL_LINE_HEIGHT;
  const anchor = { x: middle.x + offset.x, y: middle.y + offset.y };
  return { minX: anchor.x - width / 2 - LABEL_GAP.x, minY: anchor.y - height - LABEL_GAP.y, maxX: anchor.x + width / 2 + LABEL_GAP.x, maxY: anchor.y + LABEL_GAP.y };
}

export function shaftLength(curve: LinkCurve): number {
  return Math.hypot(curve.target.x - curve.source.x, curve.target.y - curve.source.y);
}

export function passesBehind(curve: LinkCurve, box: WorldBox): boolean {
  const inner = inflate(box, -2);
  for (let index = 1; index < CURVE_SAMPLES; index++) {
    const point = quadratic(curve.source, curve.control, curve.target, index / CURVE_SAMPLES);
    if (point.x > inner.minX && point.x < inner.maxX && point.y > inner.minY && point.y < inner.maxY) return true;
  }
  return false;
}

export type DrawnLink = { ends: [string, string]; curve: LinkCurve; label?: WorldBox };

export function drawnLink(ends: [string, string], source: WorldBox, target: WorldBox, label?: string, fontSize?: number, bend?: WorldPoint, labelOffset?: WorldPoint): DrawnLink {
  const curve = linkCurve(source, target, bend);
  return { ends, curve, ...(label ? { label: labelBox(curve, label, fontSize, labelOffset) } : {}) };
}

/** How far across its chord the app lets a Link bend, as `LinkOffsetBounds` sets it. */
export const BEND_ACROSS_LIMIT = 240;
const BEND_STEP = 40;

export function bendCandidates(source: WorldBox, target: WorldBox): WorldPoint[] {
  const from = center(source);
  const to = center(target);
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const across = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
  const bends = [{ x: 0, y: 0 }];
  for (let distance = BEND_STEP; distance <= BEND_ACROSS_LIMIT; distance += BEND_STEP) {
    for (const side of [1, -1]) bends.push({ x: Math.round(across.x * distance * side), y: Math.round(across.y * distance * side) });
  }
  return bends;
}

export function readableBend(ends: [string, string], boxes: [WorldBox, WorldBox], label: string | undefined, fontSize: number | undefined, blocks: Array<{ key: string; box: WorldBox }>, labels: WorldBox[], regions: WorldBox[] = []): { bend: WorldPoint; link: DrawnLink } | undefined {
  for (const bend of bendCandidates(boxes[0], boxes[1])) {
    const link = drawnLink(ends, boxes[0], boxes[1], label, fontSize, bend);
    if (linkReads(link, boxes, blocks, labels, regions)) return { bend, link };
  }
  return undefined;
}

export function linkReads(link: DrawnLink, ends: [WorldBox, WorldBox], blocks: Array<{ key: string; box: WorldBox }>, labels: WorldBox[], regions: WorldBox[] = []): boolean {
  if (shaftLength(link.curve) < SHORTEST_SHAFT) return false;
  const label = link.label;
  if (label && regions.some((region) => straddles(label, region))) return false;
  if (label && ends.some((end) => overlaps(inflate(end, LABEL_CLEARANCE), label))) return false;
  for (const block of blocks) {
    if (link.ends.includes(block.key)) continue;
    if (label && overlaps(inflate(block.box, LABEL_CLEARANCE), label)) return false;
    if (passesBehind(link.curve, block.box)) return false;
  }
  if (labels.some((other) => passesBehind(link.curve, other))) return false;
  return !label || labels.every((other) => !overlaps(inflate(other, LABEL_CLEARANCE), label));
}

export function clearOfLinks(key: string, box: WorldBox, links: DrawnLink[]): boolean {
  return links.every((link) => link.ends.includes(key) || (!passesBehind(link.curve, box) && !(link.label && overlaps(inflate(link.label, LABEL_CLEARANCE), box))));
}

/** The app's Region title: inset from the Region's top-left corner, one line at 13pt, wrapping at 280. */
const REGION_TITLE = { insetX: 16, insetY: 14, fontSize: 13, wrap: 280 } as const;

export function regionTitleBox(region: WorldBox, title: string): WorldBox {
  const width = Math.min(REGION_TITLE.wrap, title.length * REGION_TITLE.fontSize * LABEL_EM_PER_CHARACTER);
  const lines = Math.max(1, Math.ceil((title.length * REGION_TITLE.fontSize * LABEL_EM_PER_CHARACTER) / REGION_TITLE.wrap));
  const minX = region.minX + REGION_TITLE.insetX;
  const minY = region.minY + REGION_TITLE.insetY;
  return { minX, minY, maxX: minX + width, maxY: minY + lines * REGION_TITLE.fontSize * LABEL_LINE_HEIGHT };
}

function straddles(box: WorldBox, region: WorldBox): boolean {
  const inside = box.minX >= region.minX && box.maxX <= region.maxX && box.minY >= region.minY && box.maxY <= region.maxY;
  return overlaps(box, region) && !inside;
}

function center(box: WorldBox): WorldPoint {
  return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
}

function controlThrough(from: WorldPoint, to: WorldPoint, middle: WorldPoint): WorldPoint {
  return { x: (4 * middle.x - from.x - to.x) / 2, y: (4 * middle.y - from.y - to.y) / 2 };
}

function quadratic(from: WorldPoint, control: WorldPoint, to: WorldPoint, t: number): WorldPoint {
  return { x: (1 - t) ** 2 * from.x + 2 * (1 - t) * t * control.x + t ** 2 * to.x, y: (1 - t) ** 2 * from.y + 2 * (1 - t) * t * control.y + t ** 2 * to.y };
}

function edgePoint(box: WorldBox, toward: WorldPoint, padding: number): WorldPoint {
  const middle = center(box);
  const dx = toward.x - middle.x;
  const dy = toward.y - middle.y;
  if (dx === 0 && dy === 0) return middle;
  const scaleX = dx === 0 ? Infinity : ((box.maxX - box.minX) / 2 + padding) / Math.abs(dx);
  const scaleY = dy === 0 ? Infinity : ((box.maxY - box.minY) / 2 + padding) / Math.abs(dy);
  const scale = Math.min(scaleX, scaleY);
  return { x: middle.x + dx * scale, y: middle.y + dy * scale };
}

export type Scene = {
  cards: Array<{ key: string; box: WorldBox }>;
  annotations: WorldBox[];
  links: Array<{ ends: [string, string]; label?: string; fontSize?: number }>;
};

export function unreadableCount(scene: Scene): number {
  const boxOf = new Map(scene.cards.map((card) => [card.key, card.box]));
  const blocks = [...scene.cards, ...scene.annotations.map((box, index) => ({ key: `annotation:${index}`, box }))];
  const links = scene.links.flatMap((link) => {
    const source = boxOf.get(link.ends[0]);
    const target = boxOf.get(link.ends[1]);
    return source && target && link.ends[0] !== link.ends[1] ? [{ link: drawnLink(link.ends, source, target, link.label, link.fontSize), ends: [source, target] as [WorldBox, WorldBox] }] : [];
  });
  let count = 0;
  links.forEach(({ link, ends }, index) => {
    const labels = links.filter((_other, other) => other !== index).flatMap((other) => other.link.label ?? []);
    if (!linkReads(link, ends, blocks, labels)) count++;
  });
  const drawn = links.map(({ link }) => link);
  for (const block of blocks) if (!clearOfLinks(block.key, block.box, drawn)) count++;
  for (let a = 0; a < blocks.length; a++) for (let b = a + 1; b < blocks.length; b++) if (overlaps(blocks[a].box, blocks[b].box)) count++;
  return count;
}
