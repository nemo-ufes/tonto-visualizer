import type { EdgeRoute, ViewModel } from 'tonto-view';
import { edgeTouches } from 'tonto-view/outline';
import type { Rect } from './geometry.js';
import { segmentHitsRect } from './geometry.js';

/** Stored routes invalidated by moved, resized, or newly restored cards. */
export function routesAffectedBy(
    view: ViewModel,
    positions: Record<string, Rect>,
    routes: Record<string, EdgeRoute>,
    changedNodes: ReadonlySet<string>,
    preserve: ReadonlySet<string> = new Set()
): string[] {
    if (changedNodes.size === 0) {
        return [];
    }
    const changed = [...changedNodes];
    return view.edges.filter(edge => {
        if (preserve.has(edge.id)) {
            return false;
        }
        // Through an ontology frame as well: the frame is drawn round its
        // packages, so moving one of them moves where the frame's lines start.
        if (edgeTouches(view, edge, changedNodes)) {
            return true;
        }
        const points = routes[edge.id]?.points;
        return points !== undefined && changed.some(id => {
            const rect = positions[id];
            return rect !== undefined && points.slice(1).some((point, index) =>
                segmentHitsRect(points[index]!, point, rect, 4));
        });
    }).map(edge => edge.id);
}
