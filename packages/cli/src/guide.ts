/**
 * Operating rules for changing a saved diagram.
 *
 * Printed by `tonto-view --guide`. A modelling repository's AGENTS.md should
 * point here rather than copy this text: the rules are the CLI's contract, and
 * they have to move with the version that repository pinned. `--help` stays
 * the flag list.
 */

export const guide = `# Changing a diagram

\`tonto-view\` reads a Tonto model and a saved diagram. The model is the
\`.tonto\` file. The diagram is a \`.tontoview\` file: positions, routes, hidden
elements and the options that produced the picture. Changing a diagram never
edits the model. SVG written by \`--svg\` is a rendering, not a source file.

These are the rules for this command. A repository's AGENTS.md should point
here (\`tonto-view --guide\`) rather than copy them. What that file should say
for itself is only what this command cannot know: that the repository has
diagrams, which \`tonto-view\` is installed, and where its views live.

## Look before moving anything

Inspect the view you mean to change, and render it before calling a layout
done. A defect in a route is obvious in the picture and invisible in the JSON.

    tonto-view models/academia.tonto --view models/views/academia.classes.tontoview --inspect
    tonto-view models/academia.tonto --view models/views/academia.classes.tontoview --edit edit.json --svg --output preview.svg

Copy element ids from that inspection. A class id is the qualified name the
model declares (\`package::Name\`, or a bare name when there is no package). An
edge id is derived: \`gen:specific->general\`, \`inst:instance->type\`,
\`set:package::Name\`, or \`rel:source->target:stereotype:name\`, with \`#2\` when
the same relation is declared twice. A line number, an array index, and a
guess are not ids.

In VS Code, prefer the command \`tonto.viz.runViewOperation\`. It takes absolute
paths, reads unsaved \`.tonto\` buffers, and uses the live arrangement when that
view is open. A CLI write to a view the panel has open can race with it; use
the command, or close the panel first.

## What an edit may say

Put the change in an edit document and pass it with \`--edit\`. It may set
\`content\`, \`display\`, and \`layout\`; \`hide\` and \`show\` take element ids;
\`nodes\` takes positions and sizes keyed by node id; \`edges\` takes route
guides keyed by edge id. \`arrange\` is \`"all"\` or a list of node ids. The same
document is the \`edit\` argument of \`tonto.viz.runViewOperation\`.

A node edit may give \`x\`, \`y\`, \`width\`, and \`height\`, and may omit any of
them. An edge edit may give \`points\` and \`labelOffset\`. \`points\` is the whole
guide, both ends included, not only the bends. \`null\` as a node or edge entry
clears that placement or route; a \`null\` width, height, guide, or label
offset clears only that field. \`content.includedPackages: null\` restores
package selection from the view's scope. Hiding or showing either reading of
an inverse association applies to the pair.

Do not invent fields. Unknown option names are rejected, and a view written
by hand with a field the reader does not know loses that field. Do not store
the sampled curves of a drawing; the guide is the arrangement, and the curve
is computed from it.

Changing \`routing\` drops saved routes. Moving a box drops the saved routes of
the edges that no longer meet it. Do not put those bends back.

## The arrangement belongs to the modeller

A saved position is work. Adding a class, showing one, or redrawing after a
model edit must not move anything already placed. \`--arrange\`,
\`--arrange-only\`, and \`arrange\` place what you name, and nothing else. Name
a node only when that node is supposed to move.

A saved width or height is a minimum: the card must not be drawn smaller than
the file asked for. A drag that does not resize leaves that minimum alone.

An automatic drawing that nobody has changed is not a file. Do not create a
view file for one. A preview writes nothing. Persist only with \`--write-view\`
or \`writeView\`: the same path updates that view, a new path duplicates it,
and any other existing file needs \`--replace\` or \`replace: true\`. \`--fresh\`
and \`fresh: true\` keep the settings and clear positions, routes, and hidden
ids; use them only for a new arrangement, never to tidy one.

While a model does not parse, the panel keeps the last picture that did. Do
not delete placements to match the broken text. An id left behind by a rename
that was not recognised is kept on purpose. Do not drop unknown entries from
a view file as cleanup.

## Which picture

\`diagram\` is \`classes\` or \`packages\`. Set it explicitly with \`--diagram\` or
the \`diagram\` field. A package diagram needs a bundled ontology manifest or a
workspace directory. Ontology ids for \`--expand-ontology\`, or for
\`expandedOntologies\`, come from the inspection; do not guess them.

A committed arrangement lives under the model's \`views/\` directory and is
reviewed with the model. In VS Code, renaming or moving a model takes its
views along in the same edit. A manual move does not: move the matching view
files in the same change, and expect the ids inside them to follow the
qualified names.

## The model is Tonto's

Natures, parthood, and what a stereotype may relate come from \`tonto guide\`,
\`tonto explain\`, and \`tonto check\`. Do not infer them from colours, diamonds,
or edge ids.
`;
