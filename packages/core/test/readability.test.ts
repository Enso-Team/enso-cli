import { describe, expect, it } from "vitest";
import { parseCanvasIntent } from "../src/canvas-intent.js";
import { growthSteps, planGrowth, rebendLinks, type Growth } from "../src/growth-apply.js";
import { CARD_GEOMETRY, SYMBOL_GEOMETRY } from "../src/layout.js";
import { markWorldBox } from "../src/mark-model.js";
import { ANNOTATION_END_GAP, ANNOTATION_REACH, SHORTEST_SHAFT, clearOfLinks, drawnLink, labelBox, linkCurve, linkReads, passesBehind, shaftLength, type DrawnLink } from "../src/readability.js";
import { centeredBox, type WorldBox } from "../src/world-box.js";

const CANVAS = "22222222-2222-4222-8222-222222222222";

type Write = { node?: string; links?: Array<{ source: string; target: string; label: string }>; excerpt?: string };

const linkId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

function growDiagram(writes: Write[]) {
  const canvas = { nodes: [] as Array<Record<string, unknown>>, links: [] as Array<Record<string, unknown>>, excerpts: [] as Array<Record<string, unknown>> };
  let growth: Growth | undefined;
  writes.forEach((write, index) => {
    const intent = parseCanvasIntent({
      canvas: "current",
      nodes: write.node ? [{ kind: "note", mode: "place", note: write.node }] : [],
      links: (write.links ?? []).map((link) => ({ mode: "create", ...link })),
      excerpts: write.excerpt && write.node ? [{ mode: "create", note: write.node, text: write.excerpt }] : []
    });
    const plan = planGrowth(intent, canvas, growth, CANVAS, 1_000 * (index + 1));
    growth = plan.growth;
    for (const node of plan.intent.nodes) {
      if (node.kind !== "note" || !("x" in node) || node.x === undefined || node.y === undefined) continue;
      const title = node.mode === "place" ? node.note : node.selector;
      const box = centeredBox({ x: node.x, y: node.y }, CARD_GEOMETRY.nodeWidth, CARD_GEOMETRY.nodeHeight);
      const placed = { id: title, title, position: { x: node.x, y: node.y }, bounds: { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY } };
      const existing = canvas.nodes.findIndex((item) => item.id === title);
      if (existing >= 0) canvas.nodes[existing] = placed;
      else canvas.nodes.push(placed);
    }
    for (const link of plan.intent.links) {
      if (link.mode === "create") canvas.links.push({ id: linkId(canvas.links.length), sourceNodeID: link.source, targetNodeID: link.target, label: link.label, bend: link.bend ?? { x: 0, y: 0 } });
      if (link.mode === "update" && link.bend) canvas.links.find((item) => item.id === link.id)!.bend = link.bend;
    }
    for (const excerpt of plan.intent.excerpts) {
      if (excerpt.mode !== "create" || excerpt.x === undefined || excerpt.y === undefined) continue;
      const box = markWorldBox({ x: excerpt.x, y: excerpt.y, width: excerpt.width, text: excerpt.text });
      canvas.excerpts.push({ id: linkId(1000 + canvas.excerpts.length), linkedNodeID: excerpt.note, text: excerpt.text, bounds: { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY } });
    }
  });
  return canvas;
}

function unreadableParts(canvas: ReturnType<typeof growDiagram>): string[] {
  const boxOf = (item: Record<string, unknown>): WorldBox => {
    const { x, y, width, height } = item.bounds as { x: number; y: number; width: number; height: number };
    return { minX: x, minY: y, maxX: x + width, maxY: y + height };
  };
  const cards = canvas.nodes.map((node) => ({ key: String(node.id), box: boxOf(node) }));
  const excerpts = canvas.excerpts.map((excerpt) => ({ key: `excerpt of ${String(excerpt.linkedNodeID)}`, box: boxOf(excerpt) }));
  const blocks = [...cards, ...excerpts];
  const links: DrawnLink[] = canvas.links.map((link) => {
    const ends: [string, string] = [String(link.sourceNodeID), String(link.targetNodeID)];
    return drawnLink(ends, cards.find((card) => card.key === ends[0])!.box, cards.find((card) => card.key === ends[1])!.box, link.label as string, undefined, link.bend as { x: number; y: number });
  });
  const problems: string[] = [];
  links.forEach((link, index) => {
    const ends: [WorldBox, WorldBox] = [cards.find((card) => card.key === link.ends[0])!.box, cards.find((card) => card.key === link.ends[1])!.box];
    const labels = links.filter((_other, other) => other !== index).flatMap((other) => other.label ?? []);
    if (!linkReads(link, ends, blocks, labels)) problems.push(`${link.ends.join(" → ")} does not read`);
  });
  for (const block of blocks) if (!clearOfLinks(block.key, block.box, links)) problems.push(`${block.key} sits on a Link`);
  for (let a = 0; a < blocks.length; a++) {
    for (let b = a + 1; b < blocks.length; b++) {
      const [one, two] = [blocks[a].box, blocks[b].box];
      if (one.minX < two.maxX && two.minX < one.maxX && one.minY < two.maxY && two.minY < one.maxY) problems.push(`${blocks[a].key} covers ${blocks[b].key}`);
    }
  }
  return problems;
}

describe("the app's Link geometry", () => {
  it("runs a straight Link between the padded edges of two cards and seats its label on the midpoint", () => {
    const upper = centeredBox({ x: 0, y: 0 }, 220, 140);
    const lower = centeredBox({ x: 0, y: 400 }, 220, 140);
    const curve = linkCurve(upper, lower);
    expect(curve.source).toEqual({ x: 0, y: 82.4 });
    expect(curve.target).toEqual({ x: 0, y: 317.6 });
    const label = labelBox(curve, "sends requests", 14);
    expect(label.maxY).toBeCloseTo(202);
    expect((label.minX + label.maxX) / 2).toBeCloseTo(0);
  });

  it("slides a bent Link's ends around each card toward the bend, as the apps draw it", () => {
    const curve = linkCurve(centeredBox({ x: 0, y: 0 }, 220, 140), centeredBox({ x: 600, y: 0 }, 220, 140), { x: 0, y: -200 });
    expect(curve.source.y).toBeCloseTo(-82.4);
    expect(curve.target.y).toBeCloseTo(-82.4);
  });

  it("leaves an annotation far enough from its Node for its Link to show a shaft past the arrow", () => {
    const card = centeredBox({ x: 0, y: 0 }, 220, 140);
    const excerpt = { minX: card.maxX + ANNOTATION_REACH, minY: card.minY, maxX: card.maxX + ANNOTATION_REACH + 260, maxY: card.minY + 60 };
    expect(shaftLength(linkCurve(card, excerpt)) - ANNOTATION_END_GAP).toBeGreaterThanOrEqual(SHORTEST_SHAFT);
  });

  it("does not read a Link whose line runs through another Link's label", () => {
    const upper = centeredBox({ x: 0, y: 0 }, 220, 140);
    const lower = centeredBox({ x: 0, y: 600 }, 220, 140);
    const link = drawnLink(["upper", "lower"], upper, lower);
    const across = { minX: -40, minY: 280, maxX: 40, maxY: 300 };
    expect(linkReads(link, [upper, lower], [], [across])).toBe(false);
    expect(linkReads(link, [upper, lower], [], [{ ...across, minX: 200, maxX: 280 }])).toBe(true);
  });

  it("sees a Link run behind a card between its ends", () => {
    const curve = linkCurve(centeredBox({ x: 0, y: 0 }, 220, 140), centeredBox({ x: 0, y: 800 }, 220, 140));
    expect(passesBehind(curve, centeredBox({ x: 0, y: 400 }, 220, 140))).toBe(true);
    expect(passesBehind(curve, centeredBox({ x: 400, y: 400 }, 220, 140))).toBe(false);
  });
});

describe("growth keeps every part readable", () => {
  it("fans a root out to many labelled children with no label on a card or another label", () => {
    const children = ["Auth", "Billing", "Search", "Storage", "Sync", "Notifications"];
    const canvas = growDiagram([
      { node: "System" },
      ...children.map((child) => ({ node: child, links: [{ source: "System", target: child, label: `hands ${child.toLowerCase()} requests over` }] }))
    ]);
    expect(unreadableParts(canvas)).toEqual([]);
  });

  it("keeps a Link that skips back up a chain off the cards in between", () => {
    const canvas = growDiagram([
      { node: "A" },
      { node: "B", links: [{ source: "A", target: "B", label: "starts" }] },
      { node: "C", links: [{ source: "B", target: "C", label: "feeds" }] },
      { node: "D", links: [{ source: "C", target: "D", label: "writes to" }] },
      { node: "E", links: [{ source: "D", target: "E", label: "reports to" }, { source: "A", target: "E", label: "configures" }] }
    ]);
    expect(unreadableParts(canvas)).toEqual([]);
  });

  it("bends a Link added later between placed nodes around the card between them", () => {
    const canvas = growDiagram([
      { node: "A" },
      { node: "B", links: [{ source: "A", target: "B", label: "starts" }] },
      { node: "C", links: [{ source: "B", target: "C", label: "feeds" }] },
      { links: [{ source: "A", target: "C", label: "configures" }] }
    ]);
    const skip = canvas.links.find((link) => link.label === "configures")!;
    expect(skip.bend).not.toEqual({ x: 0, y: 0 });
    expect(unreadableParts(canvas)).toEqual([]);
  });

  it("places a new card off the curve an existing bent Link draws, and keeps that bend", () => {
    const card = (id: string, x: number, y: number) => ({ id, title: id, position: { x, y }, bounds: { x: x - 110, y: y - 70, width: 220, height: 140 } });
    const bend = { x: 200, y: 0 };
    const canvas = { nodes: [card("Client", 0, 0), card("Server", 0, 600)], links: [{ id: linkId(1), sourceNodeID: "Client", targetNodeID: "Server", label: "talks to", bend }], excerpts: [] };
    const intent = parseCanvasIntent({ canvas: "current", nodes: [{ kind: "note", mode: "place", note: "Cache" }], links: [{ mode: "create", source: "Client", target: "Cache", label: "reads" }] });
    const plan = planGrowth(intent, canvas, undefined, CANVAS, 1_000);
    const cache = plan.intent.nodes[0] as { x: number; y: number };
    const talks = drawnLink(["Client", "Server"], centeredBox({ x: 0, y: 0 }, 220, 140), centeredBox({ x: 0, y: 600 }, 220, 140), "talks to", undefined, bend);
    expect(plan.intent.links.filter((link) => link.mode === "update")).toEqual([]);
    expect(clearOfLinks("Cache", centeredBox(cache, CARD_GEOMETRY.nodeWidth, CARD_GEOMETRY.nodeHeight), [talks])).toBe(true);
  });

  it("gives a card's excerpt a full reach in a growth that began with a symbol", () => {
    const first = planGrowth(parseCanvasIntent({ canvas: "current", direction: "LR", nodes: [{ kind: "note", mode: "place", note: "App", appearance: "mobileApp" }] }), { nodes: [], links: [], excerpts: [] }, undefined, CANVAS, 1_000);
    const app = first.intent.nodes[0] as { x: number; y: number };
    const symbol = centeredBox(app, SYMBOL_GEOMETRY.nodeWidth, SYMBOL_GEOMETRY.nodeHeight);
    const canvas = { nodes: [{ id: "App", title: "App", appearance: "mobileApp", position: app, bounds: { x: symbol.minX, y: symbol.minY, width: symbol.maxX - symbol.minX, height: symbol.maxY - symbol.minY } }], links: [], excerpts: [] };
    const second = planGrowth(parseCanvasIntent({
      canvas: "current",
      nodes: [{ kind: "note", mode: "place", note: "Canvas" }],
      links: [{ mode: "create", source: "App", target: "Canvas", label: "hosts" }],
      excerpts: [{ mode: "create", note: "Canvas", text: "Viewport = World × zoom + pan." }]
    }), canvas, first.growth, CANVAS, 2_000);
    const card = second.intent.nodes[0] as { x: number; y: number };
    const excerpt = second.intent.excerpts[0] as { x: number; y: number };
    const box = centeredBox(card, CARD_GEOMETRY.nodeWidth, CARD_GEOMETRY.nodeHeight);
    const gap = Math.max(excerpt.y - box.maxY, excerpt.x - box.maxX, box.minX - excerpt.x, box.minY - excerpt.y);
    expect(gap).toBeGreaterThanOrEqual(ANNOTATION_REACH);
  });

  it("keeps link labels and lines off the excerpts pinned beside each node", () => {
    const canvas = growDiagram([
      { node: "System", excerpt: "The system routes every request through one coordinator." },
      { node: "API", links: [{ source: "System", target: "API", label: "serves requests through" }], excerpt: "Each handler validates its input before it reaches storage." },
      { node: "Store", links: [{ source: "API", target: "Store", label: "persists records in" }], excerpt: "Writes go through one transaction per request." },
      { node: "Cache", links: [{ source: "API", target: "Cache", label: "reads hot keys from" }, { source: "System", target: "Cache", label: "warms on start" }] },
      { node: "Jobs", links: [{ source: "System", target: "Jobs", label: "schedules" }, { source: "Jobs", target: "Store", label: "compacts" }], excerpt: "Jobs run on a fixed schedule." }
    ]);
    expect(unreadableParts(canvas)).toEqual([]);
  });
});

describe("raw operations that move nodes", () => {
  const node = (id: string, y: number) => ({ id, title: id, position: { x: 0, y }, bounds: { x: -110, y: y - 70, width: 220, height: 140 } });
  const skip = { id: "00000000-0000-4000-8000-000000000001", sourceNodeID: "a", targetNodeID: "c", label: "configures", bend: { x: 0, y: 0 } };

  it("bend the Links on a moved node that would run behind a card", () => {
    const updates = rebendLinks({ nodes: [node("a", 0), node("b", 400), node("c", 800)], links: [skip] }, ["c"]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ type: "link.update", id: skip.id });
    expect(updates[0].bend).not.toEqual({ x: 0, y: 0 });
  });

  it("bend a Link a moved card now sits behind", () => {
    expect(rebendLinks({ nodes: [node("a", 0), node("b", 400), node("c", 800)], links: [skip] }, ["b"])).toHaveLength(1);
  });

  it("an intent that moves a node takes its Links' bends afresh", () => {
    const bent = { ...skip, targetNodeID: "b", bend: { x: 240, y: 0 } };
    const intent = parseCanvasIntent({ canvas: "current", nodes: [{ kind: "note", mode: "update", selector: "a", x: 0, y: -100 }] });
    const plan = planGrowth(intent, { nodes: [node("a", 0), node("b", 400)], links: [bent] }, undefined, CANVAS, 1_000);
    expect(plan.intent.links).toEqual([{ mode: "update", id: skip.id, bend: { x: 0, y: 0 } }]);
  });

  it("an intent that moves a node brings its Links' labels home", () => {
    const slid = { ...skip, targetNodeID: "b", labelOffset: { x: 0, y: 40 } };
    const intent = parseCanvasIntent({ canvas: "current", nodes: [{ kind: "note", mode: "update", selector: "a", x: 0, y: -100 }] });
    const plan = planGrowth(intent, { nodes: [node("a", 0), node("b", 400)], links: [slid] }, undefined, CANVAS, 1_000);
    expect(plan.intent.links).toEqual([{ mode: "update", id: skip.id, bend: { x: 0, y: 0 }, labelOffset: { x: 0, y: 0 } }]);
  });

  it("leave Links straight on an app that does not report bends", () => {
    const { bend: _bend, ...unbent } = skip;
    expect(rebendLinks({ nodes: [node("a", 0), node("b", 400), node("c", 800)], links: [unbent] }, ["c"])).toEqual([]);
  });

  it("leave Links clear of the moved nodes alone", () => {
    const aside = { id: "x", title: "x", position: { x: 900, y: 400 }, bounds: { x: 790, y: 330, width: 220, height: 140 } };
    expect(rebendLinks({ nodes: [node("a", 0), node("b", 400), node("c", 800), aside], links: [skip] }, ["x"])).toEqual([]);
  });

  it("straighten a bend that now runs behind a card", () => {
    const aside = { id: "x", title: "x", position: { x: 240, y: 200 }, bounds: { x: 130, y: 130, width: 220, height: 140 } };
    const bent = { ...skip, targetNodeID: "b", bend: { x: 240, y: 0 } };
    expect(rebendLinks({ nodes: [node("a", 0), node("b", 400), aside], links: [bent] }, ["a"])).toEqual([{ type: "link.update", id: skip.id, bend: { x: 0, y: 0 } }]);
  });
});

describe("tidy", () => {
  function crossedGrowth() {
    const steps = growthSteps(CARD_GEOMETRY, "TB");
    const anchor = { x: 25_000, y: 25_000 };
    const spots: Record<string, [number, number]> = { A: [0, 0], B: [1, -1], C: [1, 1], D: [2, 1], E: [2, -1] };
    const members = Object.entries(spots).map(([note, [rank, slot]]) => ({ note, rank, slot, fixed: false, x: anchor.x + slot * steps.slot, y: anchor.y + rank * steps.rank }));
    const growth: Growth = { canvasID: CANVAS, startedAt: 0, lastWriteAt: 0, direction: "TB", symbols: false, anchor, nodes: members, regions: [] };
    const nodes = members.map((member) => {
      const box = centeredBox(member, CARD_GEOMETRY.nodeWidth, CARD_GEOMETRY.nodeHeight);
      return { id: member.note, title: member.note, position: { x: member.x, y: member.y }, bounds: { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY } };
    });
    const pairs = [["A", "B"], ["A", "C"], ["B", "D"], ["C", "E"]];
    const links = pairs.map(([source, target], index) => ({ id: linkId(index), sourceNodeID: source, targetNodeID: target, label: "feeds", bend: { x: 0, y: 0 } }));
    const d = members.find((member) => member.note === "D")!;
    const excerpt = { id: linkId(100), linkedNodeID: "D", text: "Drains the queue.", bounds: { x: d.x + 160, y: d.y - 40, width: 200, height: 60 } };
    return { growth, context: { nodes, links, excerpts: [excerpt], marks: [] }, d, excerpt };
  }

  it("uncrosses the Links and carries each excerpt along with its node", () => {
    const { growth, context, d, excerpt } = crossedGrowth();
    const plan = planGrowth(parseCanvasIntent({ canvas: "current", tidy: true }), context, growth, CANVAS, 1_000);
    expect(plan.report?.tidy).toMatchObject({ applied: true, crossingsBefore: 1, crossingsAfter: 0 });
    expect(plan.report!.tidy!.unreadableAfter).toBeLessThanOrEqual(plan.report!.tidy!.unreadableBefore!);
    const moved = plan.intent.nodes.find((node) => "selector" in node && node.selector === "D") as { x: number; y: number };
    const carried = plan.intent.excerpts.find((item) => item.mode === "update" && item.id === excerpt.id) as { x: number; y: number };
    expect({ x: carried.x - moved.x, y: carried.y - moved.y }).toEqual({ x: excerpt.bounds.x - d.x, y: excerpt.bounds.y - d.y });
  });
});
