import type { ViewEdge, ViewModel } from './model.js';

/**
 * Applies modeller-owned visibility to an already derived view.
 *
 * Keeping this operation independent of the parser matters while the current
 * text is incomplete: the panel can still hide and restore things in the last
 * good model instead of showing a checkbox state the picture has ignored.
 */
export function filterView(view: ViewModel, hiddenIds: Iterable<string>): ViewModel {
    const hidden = new Set(hiddenIds);
    const nodes = view.nodes.filter(node => !hidden.has(node.id));
    const shown = new Set(nodes.map(node => node.id));
    const groups = view.groups
        .map(group => ({ ...group, nodes: group.nodes.filter(id => shown.has(id)) }))
        .filter(group => group.nodes.length > 0);
    // An import the manifest declares leaves from the ontology's frame, which
    // is an end as long as the frame is drawn, i.e. while it holds a package.
    const visible = new Set([...shown, ...groups.filter(group => group.kind === 'ontology').map(group => group.id)]);
    const retained = view.edges.filter(edge =>
        !hidden.has(edge.id) && visible.has(edge.source) && visible.has(edge.target));
    const edgeIds = new Set(retained.map(edge => edge.id));
    const edges: ViewEdge[] = retained.map(edge => {
        if (edge.kind !== 'relation' || !edge.inverseOf || edgeIds.has(edge.inverseOf)) {
            return edge;
        }
        const { inverseOf: _inverseOf, ...unpaired } = edge;
        return unpaired;
    });
    return {
        ...(view.kind ? { kind: view.kind } : {}),
        ...(view.focus ? { focus: view.focus } : {}),
        nodes,
        edges,
        groups,
        gensets: view.gensets.map(genset => {
            const { general, ...rest } = genset;
            return {
                ...rest,
                ...(general && visible.has(general) ? { general } : {}),
                specifics: genset.specifics.filter(id => visible.has(id)),
                categorizers: genset.categorizers.filter(id => visible.has(id))
            };
        })
    };
}
