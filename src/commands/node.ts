import { nodeDetailSchema, safeTitle, EnsoError, type EnsoEnvelope, placementSelector, validateNotePath, nodePictureSchema, nodePictureWidthSchema } from "@enso-app/core";
import { Command, InvalidArgumentError } from "commander";
import { parseNodeAppearance, parseGlyphSize, parseFontSize, parseTitleGap, parseRatioLock } from "../node-appearance.js";
import { BridgeClient } from "../client.js";

function parseDetail(text: string): string {
  const result = nodeDetailSchema.safeParse(text);
  if (!result.success) throw new InvalidArgumentError("Detail must be one line of 1–64 characters");
  return result.data;
}

function parseCoord(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new InvalidArgumentError(`${name} must be a number`);
  return parsed;
}

// The new title is the Note's filename stem, so the app appends `.md` itself.
/** Mirrors the app's rule that a title is a filename stem every wikilink can name. */
function parseRenameTitle(value: string): string {
  if (value.trim().length === 0) throw new InvalidArgumentError("new title must contain a nonblank character");
  if (value.trim() !== value) throw new InvalidArgumentError("new title cannot start or end with whitespace");
  if (value.startsWith(".")) throw new InvalidArgumentError("new title cannot start with a dot");
  const parsed = safeTitle.safeParse(value);
  if (!parsed.success) throw new InvalidArgumentError(parsed.error.issues[0]?.message ?? "Invalid title");
  if (/[|[\]]/.test(value)) throw new InvalidArgumentError("new title cannot contain |, [, or ]; a wikilink could not name it");
  if (/\.md$/i.test(value)) throw new InvalidArgumentError("new title is the filename stem; drop the .md suffix");
  return value;
}

/**
 * An app that predates rename resolves the Node, then rejects the unknown action with
 * "Node route not found". A missing Node carries its own message and passes through.
 */
function requireRenameSupport(envelope: EnsoEnvelope): EnsoEnvelope {
  if (!envelope.ok && envelope.error.code === "not_found" && envelope.error.message === "Node route not found") {
    throw new EnsoError("app_outdated", "The Enso app does not support renaming Nodes yet", {
      ...(envelope.error.details ?? {}),
      hint: "Update the Enso app"
    });
  }
  return envelope;
}

export function registerNode(program: Command): void {
  const node = program.command("node").description("Manage Enso nodes");

  node
    .command("list")
    .option("--canvas <selector>")
    .action(async (options: { canvas?: string }) =>
      new BridgeClient().request("/v1/nodes", { query: { canvas: options.canvas } })
    );
  node
    .command("place")
    .description("Place a Note that exists in the Vault on a Canvas. Write the markdown file first.")
    .argument("<note>", "the Note's title or Vault-relative path, e.g. docs/Service.md")
    .option("--glyph-size <points>", "Icon width in World points", parseGlyphSize)
    .option("--font-size <points>", "Title size in World points", parseFontSize)
    .option("--title-gap <points>", "Icon/title gap in World points", parseTitleGap)
    .option("--lock-ratio <boolean>", "Scale the whole Node proportionally: true or false", parseRatioLock)
    .option("--detail <text>", "One line describing the note’s role on this canvas", parseDetail)
    .option("--appearance <value>", "Node visual form; card resets it", parseNodeAppearance)
    .option("--canvas <selector|current>", "target canvas")
    .option("--x <number>", "world-space center x (omit to auto-place at viewport center)")
    .option("--y <number>", "world-space center y (omit to auto-place at viewport center)")
    .option("--dry-run", "validate without mutating")
    .action(async (note: string, options: { detail?: string; appearance?: string; glyphSize?: number; fontSize?: number; titleGap?: number; lockRatio?: boolean; canvas?: string; x?: string; y?: string; dryRun?: boolean }) => {
      validateNotePath(note, "note");
      const x = parseCoord(options.x, "x");
      const y = parseCoord(options.y, "y");
      return new BridgeClient().request("/v1/nodes", {
        method: "POST",
        body: {
          kind: "note",
          title: placementSelector(note),
          ...(options.detail !== undefined ? { detail: options.detail } : {}),
          ...(options.appearance !== undefined ? { appearance: options.appearance } : {}),
          ...(options.glyphSize !== undefined ? { glyphSize: options.glyphSize } : {}),
          ...(options.fontSize !== undefined ? { fontSize: options.fontSize } : {}),
          ...(options.titleGap !== undefined ? { titleGap: options.titleGap } : {}),
          ...(options.lockRatio !== undefined ? { isResizeLocked: options.lockRatio } : {}),
          canvas: options.canvas ?? "current",
          placeExisting: true,
          ...(x !== undefined ? { x } : {}),
          ...(y !== undefined ? { y } : {}),
          dryRun: Boolean(options.dryRun)
        },
        dryRun: Boolean(options.dryRun)
      });
    });
  node
    .command("update")
    .option("--picture <path-or-identity>", "Vault picture path or identity")
    .option("--clear-detail", "Remove the generated detail")
    .option("--clear-picture", "Take off the picture")
    .option("--picture-width <points>", "Picture width in World points")
    .argument("<selector>")
    .option("--detail <text>", "One line describing the note’s role on this canvas", parseDetail)
    .option("--appearance <value>", "Node visual form; card resets it", parseNodeAppearance)
    .option("--glyph-size <points>", "Icon width in World points", parseGlyphSize)
    .option("--clear-glyph-size", "Derive icon size from title font size")
    .option("--font-size <points>", "Title size in World points", parseFontSize)
    .option("--title-gap <points>", "Icon/title gap in World points", parseTitleGap)
    .option("--lock-ratio <boolean>", "Scale the whole Node proportionally: true or false", parseRatioLock)
    .option("--dry-run", "validate without mutating")
    .action(async (selector: string, options: { detail?: string; appearance?: string; glyphSize?: number; clearDetail?: boolean; clearGlyphSize?: boolean; picture?: string; clearPicture?: boolean; pictureWidth?: string; fontSize?: number; titleGap?: number; lockRatio?: boolean; dryRun?: boolean }) => {
      if (options.clearDetail && options.detail !== undefined) throw new InvalidArgumentError("Choose detail or clear-detail");
      if (options.clearPicture && (options.picture !== undefined || options.pictureWidth !== undefined)) throw new InvalidArgumentError("Choose clear-picture or picture and picture-width");
      const picture = options.picture === undefined ? undefined : nodePictureSchema.parse(options.picture);
      const width = options.pictureWidth === undefined ? undefined : nodePictureWidthSchema.parse(Number(options.pictureWidth));
      if (options.clearGlyphSize && options.glyphSize !== undefined) throw new InvalidArgumentError("Choose glyph-size or clear-glyph-size");
      if (options.detail === undefined && !options.clearDetail && picture === undefined && !options.clearPicture && width === undefined && options.appearance === undefined && options.glyphSize === undefined && !options.clearGlyphSize && options.fontSize === undefined && options.titleGap === undefined && options.lockRatio === undefined) {
        throw new InvalidArgumentError("Provide detail, clear-detail, appearance, glyph-size, clear-glyph-size, font-size, title-gap, or lock-ratio");
      }
      return new BridgeClient().request(`/v1/nodes/${encodeURIComponent(selector)}`, {
        method: "PUT",
        body: {
          ...(options.clearDetail ? { detail: null } : options.detail !== undefined ? { detail: options.detail } : {}),
          ...(picture !== undefined ? { appearancePicture: picture } : options.clearPicture ? { appearancePicture: null } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(options.appearance !== undefined ? { appearance: options.appearance } : {}),
          ...(options.clearGlyphSize ? { glyphSize: null } : options.glyphSize !== undefined ? { glyphSize: options.glyphSize } : {}),
          ...(options.fontSize !== undefined ? { fontSize: options.fontSize } : {}),
          ...(options.titleGap !== undefined ? { titleGap: options.titleGap } : {}),
          ...(options.lockRatio !== undefined ? { isResizeLocked: options.lockRatio } : {}),
          dryRun: Boolean(options.dryRun)
        },
        dryRun: Boolean(options.dryRun)
      });
    });
  node
    .command("move")
    .description("Move a Node on the current Canvas. There is no --canvas flag: the Canvas the app has open is the one edited.")
    .argument("<selector>")
    .requiredOption("--x <number>", "world-space center x")
    .requiredOption("--y <number>", "world-space center y")
    .option("--dry-run", "validate without mutating")
    .action(async (selector: string, options: { x: string; y: string; dryRun?: boolean }) =>
      new BridgeClient().request(`/v1/nodes/${encodeURIComponent(selector)}`, {
        method: "PUT",
        body: { x: Number(options.x), y: Number(options.y), dryRun: Boolean(options.dryRun) },
        dryRun: Boolean(options.dryRun)
      })
    );
  node
    .command("remove")
    .argument("<selector>")
    .option("--dry-run", "validate without mutating")
    .action(async (selector: string, options: { dryRun?: boolean }) =>
      new BridgeClient().request(`/v1/nodes/${encodeURIComponent(selector)}`, {
        method: "DELETE",
        body: { dryRun: Boolean(options.dryRun) },
        dryRun: Boolean(options.dryRun)
      })
    );
  node
    .command("rename")
    .description(
      "Rename a Node's Note: renames its markdown file, rewrites [[wikilinks]] across the Vault, and updates references in every Canvas. There is no --canvas flag: the selector resolves on the Canvas the app has open."
    )
    .argument("<selector>")
    .argument("<new-title>", "the Note's new filename stem, without .md")
    .option("--dry-run", "validate without mutating")
    .action(async (selector: string, newTitle: string, options: { dryRun?: boolean }) => {
      const title = parseRenameTitle(newTitle);
      return new BridgeClient()
        .request(`/v1/nodes/${encodeURIComponent(selector)}/rename`, {
          method: "POST",
          body: { title, dryRun: Boolean(options.dryRun) },
          dryRun: Boolean(options.dryRun)
        })
        .then(requireRenameSupport);
    });
  node
    .command("neighbors")
    .argument("<selector>")
    .option("--depth <n>", "neighbor traversal depth", "1")
    .action(async (selector: string, options: { depth: string }) =>
      new BridgeClient().request(`/v1/nodes/${encodeURIComponent(selector)}/neighbors`, {
        query: { depth: Number(options.depth) }
      })
    );
}
