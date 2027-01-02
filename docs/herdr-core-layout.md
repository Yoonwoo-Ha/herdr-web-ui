# Ovis's layout on herdr-core

When the Herdr app owns the layout, Ovis only reads its `herdr-app` document. Otherwise,
clients share two kinds of state. Moving a pane changes its labels first, so an interrupted
write can leave the layout one step behind the terminals.

## Terminal labels

`herdr.space` and `herdr.tab` determine membership. The [snapshot reader](../packages/hc/snapshot.ts)
interprets names and placement, including a helper deliberately moved to Other terminals.
`ovis.workspace` holds a workspace's name. One that is only its folder's goes with the work to another
project ([rule](../packages/api/works-at.ts)), unless `ovis.named` says that somebody renamed it.
[OpenCode's session labels](../apps/host/herdr-core/core-wire.ts) identify conversations across restarts.

## The `ovis-layout` document

Inspect the order, splits and zoom with `hc doc get ovis-layout`. See
[`OvisLayout` and `reconcile`](../packages/hc/layout-doc.ts) for the schema and how labels
override a stale tree. [Placement examples](../packages/hc/layout-doc.test.ts) show how a split
survives changes to terminal size or membership.

### Writing it

Use [`editLayout`](../packages/hc/layout-ops.ts) for versioned edits. It checks ownership and
schema, reads the document before the terminals and retries a conflict once.
[Concurrent edit tests](../apps/host/herdr-core/core-wire.test.ts) cover the order of those calls.

### App and SDK edits

Even when the Herdr app arranges the core, Ovis can start a new tab in an existing workspace.
The new terminal carries the workspace's `herdr.space` and a fresh `herdr.tab`. Neither client
needs to write a layout document for this. Splits and moves still require Ovis to own the layout.

After HTTP 409 `layout_not_saved`, inspect the panes before acting again. The shell already
started, so repeating a split can create another. See the [app and SDK conflict cases](../apps/host/routes/sdk-workspaces.test.ts).
