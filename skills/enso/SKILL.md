---
name: enso
description: Work with the user on an Enso Canvas. Use when they want something explained or mapped on a diagram, a design ported, a canvas revised, what they wrote on a canvas acted on, or code built from one.
---
# Enso

## Choose the integration

Preserve the supplied vault and canvas target. Follow an explicit user request for the CLI.

Otherwise, prefer Enso MCP whenever its tools are available in this session. Look for `enso_canvas_context` under the provider’s tool prefix and follow the MCP server’s instructions. Keep prompt box requests and attached canvas references on MCP. If access fails, report the blocker and keep the original target.

Read the [CLI workflow](references/cli.md) only for an explicit CLI request or an external agent with CLI access alone.

## Check the installed CLI skill

Once per session, when Node and network access are available, run `node scripts/check-remote.mjs` from this skill's directory. Report differences from upstream briefly. Local edits can also cause differences. Keep installed files intact and continue the task if the check is unavailable.
