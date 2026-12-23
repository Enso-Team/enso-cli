---
name: enso
description: Work with the user on an Enso Canvas. Use when they want something explained or mapped on a diagram, a design ported, a canvas revised, what they wrote on a canvas acted on, or code built from one.
---
# Enso

## Choose the tool and keep the target

Look for `enso_canvas_context`, `enso_canvas_add` and `enso_canvas_apply` in the agent's available tools, including tools under a provider prefix. Choose by the message context and available tools. Keep the user's view in place.

- **Enso prompt box or attached canvas reference.** Enso supplies an `enso-canvas` record containing `canvasTarget` (vaultID and canvasID). Use Enso MCP exclusively for canvas operations with that reference. Pass the latest supplied target to every call. If the tools are missing or an operation is unavailable, explain the blocker and keep the target. A switch to the CLI requires an explicit user request.
- **External agent without a canvas reference.** Prefer Enso MCP when both tools are available. For a request about the open canvas, call `enso_canvas_context` once and retain the returned target. If the intended canvas is unclear, confirm it before writing. Use the CLI when requested or when the agent lacks the MCP capability for the task.
- **Target checks.** Treat a supplied pair of `ENSO_VAULT_ID` and `ENSO_CANVAS_ID` as immutable across tools. Stop on partial or conflicting bindings. The app checks whether it can operate on the target. On `target_not_active`, `wrong_vault` or `target_changed`, report the blocker and preserve the original target. Respect any navigation the user already authorized. Inspect the target for partial changes before retrying.
- **CLI path.** Read [references/canvas-operations.md](references/canvas-operations.md). Carry the known target through both binding flags. Keep CLI setup and verification in this path. Reserve native UI control for an explicit request.

Once per session, when Node and network access are available, run `node scripts/check-remote.mjs` from this skill's directory. Report differences from upstream briefly. Local edits can also cause differences. Keep installed files intact and continue the task if the check is unavailable.

## Goal

The Canvas must immediately be comprehensible at a glance, without opening any of its Nodes. The broader message must be understandable from Note titles, Link labels, Marks, and Excerpts alone while deeper explanations reside in the Notes of the Nodes. Your chat reply is a caption. Name the Canvas and its key takeaways in a few lines, and put the explanation itself on the Canvas.

Before offering layouts or changing an arrangement, read [references/diagram-design.md](references/diagram-design.md). When the Canvas maps code at any scope (the whole system, a module, or the files one question touches), or ports an existing diagram or design doc, also read [references/system-maps.md](references/system-maps.md).

Then work out what the user needs to understand, and offer two or three layouts as one-line sketches, such as "a map of the files the question touches, each flow a path of Links in its own color". Recommend one and wait for the user's pick, then build the layout they chose. A revision keeps the Canvas's layout unless the user asks for a new one.

## Write on the canvas

A Node's title names its concept. Its Note holds the detail behind the surface in prose. Read and edit its markdown directly.

An Excerpt shows a passage of a Note on the Canvas, linked from that Note's Node. Give relevant Nodes on the canvas an Excerpt carrying a key sentence or code, and write that sentence in the Note so it reads well on its own.

Show claims about code with code. Put the smallest snippet that proves the claim in the Note as a fenced block headed by its `path:line`: the exact lines, a pseudocode sketch, a call tree, or a diff. Excerpt the snippet when it is the Node's point. For example, a call tree:

```text
Enso/CRDT/CRDTCoordinator.swift:139
retireDeletedCanvases
  stopSyncingDeletedCanvas
  publishDiscoveryEntry(kind: .canvas, deleted: true)
```

A claim you cannot back with a snippet goes in a question Mark.

A visible Link rests on a sentence in the source Note containing `[[Target]]`. Label it with a linking phrase of two to five words that reads between the two titles as one sentence. The label holds the verb: Sync server → "sends an update on GET" → Client. Add a noun only for what the titles leave out, such as the data the Link carries ("sends a JSON patch") or the event that triggers it ("on reconnect").

A Mark is words on the Canvas that is not a part of a concept. Use Marks for the takeaway, headings, lane labels, legends, callouts and questions. For questions, connect the Mark to its related Nodes. When the user answers one of your Marks from this session, fold the answer into the Mark. Leave the user's Marks and Marks from earlier sessions in place unless asked.

When the user asks a follow-up about the Canvas, answer on the Canvas. Add or revise the Marks, Excerpts, and Nodes that carry the answer, then caption the change in chat.

## Build with MCP

For MCP, follow the server's instructions and read `enso://references/canvas-operations` before building or recovering from a failed edit. Use the bundled design references above when MCP resources are unavailable.

1. Inspect the target with `enso_canvas_context`. Read the Vault path from `enso_vault` and write each Note there before placing it.
2. Grow the diagram with `enso_canvas_add`, one Node with its Links, Marks and Excerpts per call. Set `direction` on the first step. Start with the main path, link to placed Nodes and omit coordinates for automatic placement. Quote Excerpt passages exactly.
3. Edit existing elements with `enso_canvas_apply` using IDs from context. After editing markdown, refresh each affected generated card description with `node.update` and a short `detail`, even when the wording still fits. Preserve `customDetail: true`.
4. Refresh context after changes. Verify geometry, Links and saved details.

## Revise the existing explanation

Treat each user revision as an edit to the current Canvas. Inspect the affected elements in context, reuse their IDs, and preserve unaffected Notes, positions, and user adjustments.

Link each addition to the Nodes it relates to. It lands beside them, and Nodes that were on the Canvas before you started stay where they are.

When editing a Note's markdown, keep its `<!-- annotation:<id>:start -->` and `:end -->` markers, which hold its Excerpts' passages.

Move a Mark into a Note when the user asks.

## Act on writing on the Canvas

When the user points at writing on the Canvas, read the Marks in context. Handwriting carries an interpretation. Quote an unapproved interpretation back before acting on it.

Writing addressed to you is a prompt. Do what it asks and add the result to the prompt: put a typed Mark with the answer directly below it, and place any new Nodes, Excerpts, or Marks beside it. The prompt stays in place.

## Build from a Canvas

When a Canvas is the design for code or a mockup, inspect its structure in context and read the backing Notes in the Vault. Trace the relevant Nodes, Links, Regions, lines and Marks.

## Verify with MCP

After each build or placement change, use `enso_canvas_context` with `vision: true` on the same MCP target. Follow “Inspect and repair” in [references/diagram-design.md](references/diagram-design.md). If the viewport is unavailable, check the returned geometry and report the visual verification gap.

Finish when a reader who opens no Note can state the answer from the Canvas alone, diagnostics show no fault that obstructs that reading, and every region holds exactly its members. If the Canvas needs chat to be understood, redraw the Canvas.
