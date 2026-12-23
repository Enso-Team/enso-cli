# CLI canvas operations

For agent onboarding, run `enso setup` and report any structured blocker and its hint to the person. This preserves the Local agent access setting. Start with `enso status`, `enso vault current`, and `enso canvas list`. When `status` reports `skill.stale`, pass its hint to the user. Write and read Note markdown in the returned Vault `path`. Select the intended Canvas. Each command captures one stable target; `current` captures the active Canvas once for that invocation. Use `--canvas <name|ref|canvasID>` for selection. For an unbound operation that requires a different active Canvas, ask before navigating unless the user already authorized it. Use a separate `enso canvas open <selector>` before editing. Create a missing Canvas with `enso canvas create` when the request authorizes it. Run `enso vault create <path>` only when the user asks for a new Vault, and add `--sync` only when they ask for it synced.

When a caller supplies `ENSO_VAULT_ID` and `ENSO_CANVAS_ID`, preserve that immutable binding on every CLI call. Use no `--canvas` override or navigation; apply/layout inputs use `current` or the bound `canvasID`. Partial bindings and conflicting targets fail. The equivalent flags are `--vault-id <uuid> --canvas-id <uuid>`. Binding checks correctness; app credentials govern access. On `target_not_active`, `wrong_vault`, or `target_changed`, report the error and inspect possible partial effects when the intended target is available. Let the person choose navigation and retries. Targeted commands require app bridge contract 3.

For revisions, inspect elements with `enso context --canvas <target>`. Read writing with `enso mark list`. For implementation from a Canvas, use `enso context --canvas <target> --spec` and read the referenced Notes. With a binding, omit `--canvas` throughout.

## Files and target

A Note's identity is the filename stem or Vault-relative path. Before writing a note, choose a nonempty filename other than `.` or `..`, with safe folder components and at most 255 UTF-8 bytes including `.md`. Use spaces, Unicode, and safe punctuation freely. Separators, colons, and control characters belong outside a filename component. The CLI validates canvas names, portal titles, and note placement paths before its mutations; the agent owns validation before direct filesystem writes. Place members must exist as markdown files. Before placing new Notes or adding wikilinks, run `enso check "<path>"` on that folder. Wikilink examples inside backticks or fenced blocks are literal text.

## Grow a diagram

Write to the Canvas with `enso canvas apply` so the diagram grows while the user watches:

1. Send one small intent per step: a Node with its Links, and its Excerpt or Mark. Leave out `x` and `y`, and the CLI places the Node beside its neighbors. When the Node belongs to a Region, place it `in` that Region.
2. Start at the beginning of the main path, and link each new Node to one already placed.
3. Set `direction` in the first intent.

Quote each Excerpt passage exactly as the markdown file holds it.

Small edits go through `canvas apply` too, as an intent carrying only the change. Apply without a dry run, except for the commands that rewrite Notes: `enso node rename`, `enso excerpt source`, `enso excerpt remove-from-note`, `enso mark add-to-note`, `enso mark drop-to-note`, and `enso link delete`. Use `enso layout` when the user asks to rearrange a Canvas, or for Regions nested inside Regions.

Give each note card a short description of its role with `enso node place "API" --detail "Validates access tokens"`. After each markdown edit, check the affected cards on this canvas with `enso node list`. Preserve `customDetail: true`. Refresh each generated line with `enso node update <id> --detail "Checks session cookies"`, even when the wording still fits. Verify the saved detail. Use `--clear-detail` to remove it. Canvas apply accepts `detail` on note placement and update, and `null` on update to clear it.

Dress a Note’s Node in a screenshot with `enso node update <selector> --picture Screens/Login.png --picture-width 110`; take it off with `--clear-picture`. Canvas apply note place/update accepts `appearancePicture`, `width`, and `titleWidth`.

Move a Mark into a Note with `enso mark add-to-note` or `drop-to-note` when the user asks.

After every build or placement change, run `enso context --diagnostics` and follow “Inspect and repair” in [diagram-design.md](diagram-design.md). Use `enso context --vision` for the final visual check.

Write each step's intent to a temporary JSON file outside the Vault, or pass it with `--json`. A step adds one Node with the Links to Nodes already placed, plus its Excerpt or Mark:

```json
{
  "canvas": "current",
  "direction": "TB",
  "regions": [{ "title": "Sync layer", "color": "blue" }],
  "nodes": [{ "kind": "note", "mode": "place", "note": "Sync server", "in": "Sync layer" }],
  "links": [{ "mode": "create", "source": "Client", "target": "Sync server", "label": "sends updates to" }],
  "excerpts": [{ "mode": "create", "note": "Sync server", "text": "Retries with backoff." }],
  "marks": [{ "mode": "create", "text": "Why retry here?", "connect": ["Sync server"] }]
}
```

Read the full contract with `enso canvas apply --schema`. A Mark's numeric `fontSize` ranges from 8 to 96 World points and defaults to 17, and `width` controls wrapping separately. Reset size with `enso mark update <id> --reset-size` or `enso excerpt update <id> --reset-size`. Inspected `kind: group` elements are Regions.

```sh
enso canvas apply /tmp/enso-<task>-step.json
```

A Node without `x` and `y` lands beside the Nodes it links to. Nodes you placed earlier keep their order, and a Node next to new work shifts at most half a step. `x` and `y` pin a Node where you put them. An Excerpt or connected Mark without a position goes beside its Node, and a Mark that connects to nothing goes above the drawing.

The CLI groups your applies on a Canvas into one growth. It ends after 2 minutes without a write, when the user moves one of its Nodes or reshapes one of its Regions, or on tidy. The next apply starts a new growth, and everything already on the Canvas stays where it is. `data.growth` reports the growth's `status`, the Nodes it `placed` and `moved`, and the Regions it `drawn`, `resized`, or `removed`.

## Regions

Place a Node `in` a Region by its title or id. Declare a new Region's title and color in `regions`. A declared title reuses the one Region with that title. When several share a title, the apply fails with their ids, so name the Region by id.

A Region appears around its first Node and grows with each Node placed in it. Nodes placed outside every Region stay clear of the boxes. A Region never grows over a Node that is not in it. When it has no room, the apply fails with `region_blocked`. Make the Region bigger, move what blocks it, or place the Node in another Region. A Region you drew this growth shrinks when its Nodes go and disappears when empty. Regions that were on the Canvas before only grow.

## Edit what is there

For a change to existing elements, write an intent carrying only that change. Use inspected IDs for updates and removals.

```json
{ "canvas": "current", "links": [{ "mode": "update", "id": "<link-id>", "color": "blue" }] }
```

Check `sharedNoteWrites` in the result for edits to Notes other Canvases also show.

For a requested overview, `enso canvas fit <target>` frames the open Canvas content.

## Rearrange

Growth bends each Link that would run behind a card or put its label on a card, an Excerpt, a Mark, another label, or a Region's title or edge. To choose a bend yourself, give a Link create or update a `bend` of `{x, y}` world points from the straight Link's midpoint to the point its curve passes through, at most 42 along the Link and 240 across it. `labelOffset` slides the label from the curve's midpoint, at most 56 across.

`{"canvas":"current","tidy":true}` reruns the full layout over the Nodes of the current growth. It keeps the result only when fewer parts become unreadable, or as many with fewer crossings, and moves each Node's Excerpts and Marks with it. It ends the growth.

When the user asks to rearrange a Canvas, or for Regions nested inside Regions, write a graph JSON with the target `canvas`, `members`, `edges`, optional `clusters`, and a `direction`, then run `enso layout <graph.json> --apply`. Apply when `data.warnings` is empty. Each warning carries a `hint` for its repair. `data.crossings` estimates crossing Links and does not block.

## Link and removal semantics

Two Nodes can share several Links. Each Link points at one sentence in the source Note that mentions the target, listed in its `mentions` with its own `mentionIndex`. Write one sentence per relationship, then create one Link per sentence: a create takes the first mention with no Link. In a `canvas apply` intent, a second Link for a pair names its sentence with `mentionIndex`, and a create without one leaves a pair that already shows a Link alone.

A Link's `direction` is `directed` for a one-way relationship, `bidirectional` when both Notes mention each other and the relationship runs both ways, or `undirected` for a symmetric association. The arrowhead points at the target.

Each command touches shared files differently:

- `enso node remove` removes a placement and keeps its markdown file.
- `enso node rename <selector> <new-title>` renames the file and rewrites its `[[wikilinks]]` and Canvas references. It finds the Node on the open Canvas, so open a Canvas holding the Note first, and check `unreadableNotes` for Links it could not rewrite.
- `enso excerpt source <id> --text` edits the passage in its Note. `enso excerpt delete` removes only the placement.
- `enso link remove` removes a curve from this Canvas and keeps the prose.
- `enso link delete` deletes the Link's own sentence. Every Link on that sentence goes on every Canvas, and Links on other sentences stay.
- Moving a Link endpoint rewrites its mention.
- `enso link update <id> --mention-index <n>` moves a Link to another sentence and writes nothing.

## Recover from failure

An apply runs in phases, and phases that succeeded stay applied when a later one fails. Read `appliedBatches`, `failedBatch`, `returnedIds`, and `retrySections`, then apply the smallest remaining correction. For `verification_failed`, repair the reported mismatch on the mutations that landed.

For `ambiguous_selector` or `note_ambiguous`, pick one returned candidate, usually a Vault-relative path. Prose edits can remove a Link, so refresh the inventory before removing one.

If `enso check` rejects a reference the app resolves, report the discrepancy and keep the reference that names the intended Note.

Give each note card a short description of its role with `enso node place "API" --detail "Validates access tokens"`. After each markdown edit, check the affected cards on this canvas with `enso node list`. Preserve `customDetail: true`. Refresh each generated line with `enso node update <id> --detail "Checks session cookies"`, even when the wording still fits. Verify the saved detail. Use `--clear-detail` to remove it. Canvas apply accepts `detail` on note placement and update, and `null` on update to clear it.

Dress a Note’s Node in a screenshot with `enso node update <selector> --picture Screens/Login.png --picture-width 110`; take it off with `--clear-picture`. Canvas apply note place/update accepts `appearancePicture`, `width`, and `titleWidth`.
