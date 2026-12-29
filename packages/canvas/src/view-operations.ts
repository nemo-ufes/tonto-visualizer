import type { ContentOptions, DisplayOptions, EdgeRoute, LayoutOptions, Placement, Point, ViewFile, ViewModel } from 'tonto-view';
import { contentAfter, expandInverseIds, filterDerivedMaterial, filterView, readViewFile } from 'tonto-view';
import { arrangeView } from './arrange-view.js';
import { sizeOf } from './measure.js';
import type { Positions } from './place.js';
import { movedTo, placeNewNodes } from './place.js';
import { routesAffectedBy } from './saved-routes.js';

type NodeEdit = Partial<Pick<Placement, 'x' | 'y'>> & { width?: number | null; height?: number | null };
type EdgeEdit = { points?: Point[] | null; labelOffset?: Point | null };

export interface ViewEdit {
    content?: Partial<Omit<ContentOptions, 'hidden' | 'includedPackages'>> & { includedPackages?: string[] | null };
    display?: Partial<DisplayOptions>;
    layout?: Partial<LayoutOptions>;
    hide?: string[];
    show?: string[];
    nodes?: Record<string, NodeEdit | null>;
    edges?: Record<string, EdgeEdit | null>;
    arrange?: 'all' | string[];
}

type Catalog = (content: ContentOptions) => ViewModel;

export async function editView(
    initial: ViewFile, edit: ViewEdit, catalog: Catalog, preview = true
): Promise<{ file: ViewFile; view: ViewModel; positions: Positions; routes: Record<string, EdgeRoute> }> {
    validateViewEdit(edit);
    const { includedPackages, ...contentChanges } = edit.content ?? {};
    const content = contentAfter(initial.content, contentChanges);
    if (includedPackages === null) {
        delete content.includedPackages;
    } else if (includedPackages !== undefined) {
        content.includedPackages = includedPackages;
    }
    const display = {
        ...initial.display,
        ...(edit.display?.taxonomyOnly ? { partonomyOnly: false } : {}),
        ...(edit.display?.partonomyOnly ? { taxonomyOnly: false } : {}),
        ...edit.display
    };
    const file: ViewFile = { ...initial, content, display, layout: { ...initial.layout, ...edit.layout },
        nodes: { ...initial.nodes }, edges: { ...initial.edges } };
    const complete = catalog(content);
    const modelIds = new Set([...complete.nodes, ...complete.edges].map(item => item.id));
    const changedVisibility = [...(edit.hide ?? []), ...(edit.show ?? [])];
    for (const id of changedVisibility) {
        if (!modelIds.has(id) && !(content.hidden ?? []).includes(id)) {
            throw new Error(`Unknown element ID: ${id}`);
        }
    }
    if (changedVisibility.length) {
        const hidden = new Set(content.hidden);
        for (const id of expandInverseIds(complete.edges, edit.hide ?? [])) {
            hidden.add(id);
        }
        for (const id of expandInverseIds(complete.edges, edit.show ?? [])) {
            hidden.delete(id);
        }
        content.hidden = [...hidden];
    }
    const view = filterView(filterDerivedMaterial(complete, content.derivedMaterialMode), content.hidden ?? []);
    const sizes = Object.fromEntries(view.nodes.map(node => [node.id, sizeOf(node, display)]));
    const previousSizes = Object.fromEntries(view.nodes.map(node => [node.id, sizeOf(node, initial.display)]));
    let previous = placeNewNodes(view, previousSizes, initial.nodes);
    const editsGeometry = [...Object.values(edit.nodes ?? {}), ...Object.values(edit.edges ?? {})]
        .some(entry => entry !== null);
    if (editsGeometry && view.nodes.length > 0 && !view.nodes.some(node => Object.hasOwn(initial.nodes, node.id))) {
        // Edits to a fresh diagram start from the layout an inspection showed.
        // Retain that baseline so a resize or a new route can be replayed.
        previous = (await arrangeView(view, complete, { ...file, display: initial.display }, previous)).positions;
        Object.assign(file.nodes, movedTo(previous, initial.nodes));
    }
    const visibleIds = new Set(view.nodes.map(node => node.id));
    const reset = new Set<string>();
    for (const [id, placement] of Object.entries(edit.nodes ?? {})) {
        if (placement === null) {
            if (!Object.hasOwn(file.nodes, id) && !visibleIds.has(id)) {
                throw new Error(`Unknown node ID: ${id}`);
            }
            delete file.nodes[id];
            reset.add(id);
        } else {
            const current = previous[id];
            if (!visibleIds.has(id) || !current) {
                throw new Error(`Node is outside the view: ${id}`);
            }
            const { width, height, ...coordinates } = placement;
            const node = { ...movedTo({ [id]: current }, initial.nodes)[id]!, ...coordinates };
            if (width === null) {
                delete node.width;
            } else if (width !== undefined) {
                node.width = width;
            }
            if (height === null) {
                delete node.height;
            } else if (height !== undefined) {
                node.height = height;
            }
            file.nodes[id] = node;
        }
    }

    let positions = placeNewNodes(view, sizes, file.nodes);
    if (display.routing !== initial.display.routing) {
        file.edges = {};
    } else {
        const moved = new Set([...reset, ...Object.keys(positions).filter(id => {
            const before = previous[id]!;
            const after = positions[id]!;
            return before.x !== after.x || before.y !== after.y
                || before.width !== after.width || before.height !== after.height;
        })]);
        for (const id of routesAffectedBy(complete, positions, file.edges, moved)) {
            delete file.edges[id];
        }
    }

    const only = Array.isArray(edit.arrange) ? [...new Set(edit.arrange)] : undefined;
    for (const id of only ?? []) {
        if (!visibleIds.has(id)) {
            throw new Error(`Cannot arrange a node outside the view: ${id}`);
        }
    }
    const hasPlacements = view.nodes.some(node => Object.hasOwn(file.nodes, node.id));
    let previewRoutes: Record<string, EdgeRoute> = {};
    if (edit.arrange || (preview && !hasPlacements && view.nodes.length > 0)) {
        const laid = await arrangeView(view, complete, file, positions, only);
        positions = laid.positions;
        if (edit.arrange) {
            const arranged = only ? Object.fromEntries(only.map(id => [id, positions[id]!])) : positions;
            Object.assign(file.nodes, movedTo(arranged, file.nodes));
            for (const [id, route] of Object.entries(laid.routes)) {
                if (route) {
                    file.edges[id] = route;
                } else {
                    delete file.edges[id];
                }
            }
        } else {
            // The first drawing can be arranged without making it part of the saved view.
            previewRoutes = definedRoutes(laid.routes);
        }
    }
    applyEdgeEdits(file, view, edit.edges ?? {});
    return { file, view, positions, routes: visibleRoutes(view, { ...previewRoutes, ...file.edges }) };
}

function definedRoutes(routes: Record<string, EdgeRoute | undefined>): Record<string, EdgeRoute> {
    return Object.fromEntries(Object.entries(routes).filter((entry): entry is [string, EdgeRoute] => !!entry[1]));
}

function visibleRoutes(view: ViewModel, routes: Record<string, EdgeRoute>): Record<string, EdgeRoute> {
    return Object.fromEntries(view.edges.filter(edge => Object.hasOwn(routes, edge.id))
        .map(edge => [edge.id, routes[edge.id]!]));
}

function applyEdgeEdits(file: ViewFile, view: ViewModel, edges: NonNullable<ViewEdit['edges']>): void {
    const visible = new Set(view.edges.map(edge => edge.id));
    for (const [id, route] of Object.entries(edges)) {
        if (!visible.has(id) && (route !== null || !Object.hasOwn(file.edges, id))) {
            throw new Error(`Edge is outside the view: ${id}`);
        }
        const points = route?.points === undefined ? file.edges[id]?.points : route.points;
        const labelOffset = route?.labelOffset === undefined ? file.edges[id]?.labelOffset : route.labelOffset;
        if (route === null || (!points && !labelOffset)) {
            delete file.edges[id];
        } else {
            file.edges[id] = { ...(points ? { points } : {}), ...(labelOffset ? { labelOffset } : {}) };
        }
    }
}

export function validateViewEdit(edit: ViewEdit): void {
    objectWithKeys(edit, ['content', 'display', 'layout', 'hide', 'show', 'nodes', 'edges', 'arrange'], 'edit');
    const normalized = readViewFile(edit);
    for (const key of ['content', 'display', 'layout'] as const) {
        const options = edit[key];
        if (options === undefined) {
            continue;
        }
        const names = Object.keys(normalized[key]).filter(name => name !== 'hidden');
        if (key === 'content') {
            names.push('includedPackages');
        }
        objectWithKeys(options, names, key);
        for (const [name, value] of Object.entries(options)) {
            if (key === 'content' && name === 'includedPackages' && value === null) {
                continue;
            }
            const expected = (normalized[key] as unknown as Record<string, unknown>)[name];
            if (JSON.stringify(value) !== JSON.stringify(expected)) {
                throw new Error(`Invalid ${key} option: ${name}`);
            }
        }
    }
    for (const key of ['hide', 'show', 'arrange'] as const) {
        const ids = edit[key];
        if (ids === undefined || (key === 'arrange' && ids === 'all')) {
            continue;
        }
        if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.length > 0)
            || (key === 'arrange' && ids.length === 0)) {
            throw new Error(`Invalid ${key}: expected a list of element IDs`);
        }
    }
    for (const key of ['nodes', 'edges'] as const) {
        const records = edit[key];
        if (records === undefined) {
            continue;
        }
        objectWithKeys(records, undefined, key);
        for (const [id, value] of Object.entries(records)) {
            if (value === null) {
                continue;
            }
            if (key === 'nodes') {
                objectWithKeys(value, ['x', 'y', 'width', 'height'], `node ${id}`);
                for (const [name, coordinate] of Object.entries(value)) {
                    const dimension = name === 'width' || name === 'height';
                    if (dimension && coordinate === null) {
                        continue;
                    }
                    if (typeof coordinate !== 'number' || !Number.isFinite(coordinate)
                        || (dimension && coordinate <= 0)) {
                        throw new Error(`Invalid ${name} for node ${id}`);
                    }
                }
            } else {
                objectWithKeys(value, ['points', 'labelOffset'], `edge ${id}`);
                if (Object.keys(value).length === 0
                    || ('points' in value && value.points !== null && (!Array.isArray(value.points)
                        || value.points.length < 2 || !value.points.every(isPoint)))
                    || ('labelOffset' in value && value.labelOffset !== null && !isPoint(value.labelOffset))) {
                    throw new Error(`Invalid route for edge ${id}`);
                }
            }
        }
    }
}

function objectWithKeys(value: unknown, keys: string[] | undefined, label: string): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || (keys && Object.keys(value).some(key => !keys.includes(key)))) {
        throw new Error(`Invalid ${label}`);
    }
}

function isPoint(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) {
        return false;
    }
    const point = value as { x?: number; y?: number };
    return Number.isFinite(point.x) && Number.isFinite(point.y);
}
