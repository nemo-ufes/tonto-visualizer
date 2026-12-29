import type { EdgeRoute, ViewFile, ViewModel, ViewRelation } from 'tonto-view';
import { filterDerivedMaterial, filterView } from 'tonto-view';
import { autoLayout } from './autolayout.js';
import { sizeOf } from './measure.js';
import type { Positions } from './place.js';
import { drawnSizes } from './place.js';
import { routesAffectedBy } from './saved-routes.js';

export async function arrangeView(
    view: ViewModel, complete: ViewModel, file: ViewFile, positions: Positions, only?: string[]
): Promise<{ positions: Positions; routes: Record<string, EdgeRoute | undefined> }> {
    const arrangeRelators = file.content.derivedMaterialMode !== 'relations' && view.kind !== 'packages';
    const hidden = file.content.hidden ?? [];
    const layoutView = arrangeRelators
        ? prioritizeRelatorPaths(
            filterView(filterDerivedMaterial(complete, 'relators'), hidden),
            complete.edges.filter((edge): edge is ViewRelation =>
                edge.kind === 'relation' && edge.stereotype === 'material' && !hidden.includes(edge.id))
        )
        : view;
    const layoutIds = new Set(layoutView.nodes.map(node => node.id));
    const sizes = drawnSizes(layoutView, Object.fromEntries(view.nodes.map(node =>
        [node.id, sizeOf(node, file.display)])), file.nodes);
    const current = arrangeRelators
        ? Object.fromEntries(Object.entries(positions).filter(([id]) => layoutIds.has(id)))
        : positions;
    const laid = await autoLayout(layoutView, sizes, current, {
        ...file.layout,
        ...(arrangeRelators ? {
            associationDistance: Math.min(180, Math.round(file.layout.associationDistance * 1.5))
        } : {}),
        routing: file.display.routing,
        taxonomyOnly: file.display.taxonomyOnly,
        partonomyOnly: file.display.partonomyOnly,
        packageContainers: file.display.showPackageGroups,
        ...(only ? { only: only.filter(id => layoutIds.has(id)) } : {})
    });

    const subject = only ? new Set(only) : undefined;
    const routes: Record<string, EdgeRoute | undefined> = {};
    const replaced = new Set<string>();
    for (const edge of view.edges) {
        if (!subject || subject.has(edge.source) || subject.has(edge.target)) {
            const points = arrangeRelators || (subject && (!subject.has(edge.source) || !subject.has(edge.target)))
                ? undefined : laid.routes[edge.id];
            routes[edge.id] = points ? { points } : undefined;
            if (points) {
                replaced.add(edge.id);
            }
        }
    }
    const moved = new Set(Object.keys(laid.positions).filter(id => {
        const before = positions[id];
        const after = laid.positions[id]!;
        return before && (before.x !== after.x || before.y !== after.y
            || before.width !== after.width || before.height !== after.height);
    }));
    for (const id of routesAffectedBy(complete, laid.positions, file.edges, moved, replaced)) {
        routes[id] = undefined;
    }
    return { positions: { ...positions, ...laid.positions }, routes };
}

/**
 * A relator reifies the material relation between its mediated classes. Make
 * that path part of the graph ELK arranges: an edge into the relator followed
 * by an edge out gives it an intermediate rank and makes neighbouring nodes
 * leave room for it.
 */
function prioritizeRelatorPaths(view: ViewModel, materials: readonly ViewRelation[]): ViewModel {
    const relators = new Set(view.nodes
        .filter(node => node.stereotype === 'relator').map(node => node.id));
    const materialFor = new Map<string, ViewRelation>();
    for (const material of materials) {
        for (const id of material.derivedFrom ?? []) {
            if (relators.has(id) && !materialFor.has(id)) {
                materialFor.set(id, material);
            }
        }
    }

    const mediationEdges = view.edges.filter((edge): edge is ViewRelation =>
        edge.kind === 'relation' && edge.stereotype === 'mediation');
    const mediationsFor = new Map<string, ViewRelation[]>();
    for (const edge of mediationEdges) {
        const relator = relators.has(edge.source) ? edge.source
            : relators.has(edge.target) ? edge.target : undefined;
        if (relator) {
            const edges = mediationsFor.get(relator) ?? [];
            edges.push(edge);
            mediationsFor.set(relator, edges);
        }
    }
    const directions = new Map<string, Pick<ViewRelation, 'source' | 'target'>>();
    for (const relator of relators) {
        const mediations = mediationsFor.get(relator) ?? [];
        const classAt = (edge: ViewRelation) => edge.source === relator ? edge.target : edge.source;
        const material = materialFor.get(relator);
        const sourceMediation = material
            ? mediations.find(edge => classAt(edge) === material.source)
            : mediations[0];
        const targetMediation = material
            ? mediations.find(edge => classAt(edge) === material.target)
            : mediations.find(edge => edge.id !== sourceMediation?.id);
        if (!sourceMediation || !targetMediation || sourceMediation.id === targetMediation.id) {
            continue;
        }
        const sourceClass = classAt(sourceMediation);
        const targetClass = classAt(targetMediation);
        // Use a derived material relation's reading when it names this
        // relator. Otherwise, the declaration order of its two mediations is
        // the stable direction. In both cases the layout path runs through
        // the relator, while the displayed edges keep their model direction.
        directions.set(sourceMediation.id, { source: sourceClass, target: relator });
        directions.set(targetMediation.id, { source: relator, target: targetClass });
    }

    if (directions.size === 0) {
        return view;
    }
    const edges = view.edges.map(edge => {
        const direction = directions.get(edge.id);
        return direction ? { ...edge, ...direction } : edge;
    });
    return { ...view, edges };
}
