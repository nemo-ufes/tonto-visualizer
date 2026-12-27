/**
 * Where the states of a file go, and the individuals in each.
 *
 * Every state is a drawing of its own, so each is arranged alone and the
 * frames are then set out like pictures on a page. A state `like` another
 * keeps the other's arrangement: the two are read by comparing them, and what
 * did not change has to be where it was.
 */

import type { ViewEdge, ViewGroup, ViewModel } from 'tonto-view';
import { autoLayout } from './autolayout.js';
import type { AutoLayoutRequest } from './autolayout.js';
import { stateFrame } from './frames.js';
import type { Rect, Size } from './geometry.js';
import { boundsOf, overlaps } from './geometry.js';
import { FONT } from './measure.js';
import type { Positions } from './place.js';
import { placeNewNodes } from './place.js';

const FRAME_GAP = 40;
/** How much wider than tall a page of frames is, which is about how a panel is. */
const PAGE_SHAPE = 1.5;

/** Arranges every state afresh. */
export async function arrangeStates(
    view: ViewModel, sizes: Record<string, Size>, request: AutoLayoutRequest = {}
): Promise<Positions> {
    return placeStates(view, sizes, {}, request);
}

/**
 * Positions for every individual: those already placed as they were, new ones
 * beside what they are linked to, and a state nothing of which is placed yet
 * arranged by itself. Whole frames move, and only when one has grown over
 * another -- and not at all with `keepFrames`, for a reader looking at one of
 * the states, who cannot see what it would be moving out of the way of.
 */
export async function placeStates(
    view: ViewModel, sizes: Record<string, Size>, saved: Positions, request: AutoLayoutRequest = {},
    keepFrames = false
): Promise<Positions> {
    const font = request.font ?? FONT;
    const placed = new Map<string, Positions>();
    const isFresh = new Set<string>();
    const byId = new Map(view.groups.map(group => [group.id, group]));

    const place = async (group: ViewGroup, pending: ReadonlySet<string>): Promise<Positions> => {
        const known = placed.get(group.id);
        if (known) {
            return known;
        }
        const state = viewOf(view, group);
        let positions: Positions;
        if (group.nodes.some(id => saved[id])) {
            positions = placeNewNodes(state, sizes, cornersOf(saved));
        } else {
            isFresh.add(group.id);
            const base = group.base === undefined ? undefined : byId.get(group.base);
            const seed = base && !pending.has(base.id)
                ? cornersOf(carried(base, group, await place(base, new Set([...pending, group.id])))) : {};
            const like = Object.keys(seed).length > 0 ? placeNewNodes(state, sizes, seed) : undefined;
            positions = like && isClear(like) ? like
                : (await autoLayout(state, sizes, {}, { ...request, groupByPackage: false })).positions;
        }
        placed.set(group.id, positions);
        return positions;
    };
    for (const group of view.groups) {
        await place(group, new Set());
    }

    const frames = view.groups.map(group => ({
        group, rect: stateFrame(group, boundsOf(Object.values(placed.get(group.id)!)), font)
    }));
    const settled = frames.filter(one => !isFresh.has(one.group.id));
    const collide = !keepFrames && settled.some((one, index) =>
        settled.slice(index + 1).some(other => overlaps(one.rect, other.rect)));
    // With everything new, or nothing fitting any more, the whole page is set
    // out again; otherwise the new ones go under what is there.
    const moving = settled.length === 0 || collide ? frames : frames.filter(one => isFresh.has(one.group.id));
    const under = moving === frames ? undefined : boundsOf(settled.map(one => one.rect));
    const origin = under ? { x: under.x, y: under.y + under.height + FRAME_GAP } : { x: 0, y: 0 };
    const corners = onShelves(moving.map(one => one.rect), under?.width);
    moving.forEach((one, index) => {
        const [dx, dy] = [origin.x + corners[index]!.x - one.rect.x, origin.y + corners[index]!.y - one.rect.y];
        placed.set(one.group.id, Object.fromEntries(Object.entries(placed.get(one.group.id)!)
            .map(([id, rect]) => [id, { ...rect, x: Math.round(rect.x + dx), y: Math.round(rect.y + dy) }])));
    });
    return Object.assign({}, ...placed.values()) as Positions;
}

/** One state's part of the view, as the class layout is to rank it. */
function viewOf(view: ViewModel, group: ViewGroup): ViewModel {
    const members = new Set(group.nodes);
    const edges = view.edges.filter(edge => members.has(edge.source) && members.has(edge.target))
        // What something is an instance of goes above it, as a superclass does.
        .map(edge => edge.kind === 'instantiation' ? turned(edge) : edge);
    const below = halfOfTheTop(edges);
    return {
        groups: [],
        gensets: [],
        nodes: view.nodes.filter(node => members.has(node.id)),
        edges: edges.map(edge => below.has(edge.source) ? turned(edge) : edge)
    };
}

const turned = <Edge extends ViewEdge>(edge: Edge): Edge => ({ ...edge, source: edge.target, target: edge.source });

/** More than this many side by side are put on two sides of what they mediate. */
const ONE_ROW = 5;

/**
 * Those to go under the individuals they are linked to, and not over them.
 *
 * A class of relators is one card, and its instances are as many as somebody
 * wrote: nine appointments and cases over four people made one row several
 * times as wide as a panel, with every line slanting in from its ends. Every
 * second one goes below. A whole stays over its parts.
 */
function halfOfTheTop(edges: readonly ViewEdge[]): Set<string> {
    const targets = new Set(edges.map(edge => edge.target));
    const fixed = new Set(edges.filter(edge => edge.kind !== 'relation' || edge.whole).map(edge => edge.source));
    const top = [...new Set(edges.map(edge => edge.source))].filter(id => !targets.has(id) && !fixed.has(id));
    return new Set(top.length > ONE_ROW ? top.filter((_, index) => index % 2 === 1) : []);
}

/** Places alone. A card is as large as what it holds now, whatever it held when it was placed. */
function cornersOf(positions: Positions): Record<string, { x: number; y: number }> {
    return Object.fromEntries(Object.entries(positions).map(([id, { x, y }]) => [id, { x, y }]));
}

/** The base's places, for what the state has of the same. Ids differ only in the state they start with. */
function carried(base: ViewGroup, group: ViewGroup, positions: Positions): Positions {
    const local = (id: string, of: ViewGroup) => id.slice(of.id.length - 'state:'.length + 1);
    const members = new Map(group.nodes.map(id => [local(id, group), id]));
    return Object.fromEntries(Object.entries(positions).flatMap(([id, rect]) => {
        const own = members.get(local(id, base));
        return own ? [[own, rect] as const] : [];
    }));
}

function isClear(positions: Positions): boolean {
    const rects = Object.values(positions);
    return !rects.some((rect, index) => rects.slice(index + 1).some(other => overlaps(rect, other)));
}

/** Rows of frames in the file's order, which is the order somebody wrote them to be read in. */
function onShelves(rects: readonly Rect[], atLeast = 0): Array<{ x: number; y: number }> {
    const area = rects.reduce((sum, rect) => sum + (rect.width + FRAME_GAP) * (rect.height + FRAME_GAP), 0);
    const width = Math.max(atLeast, Math.sqrt(area * PAGE_SHAPE), ...rects.map(rect => rect.width));
    let [x, y, tallest] = [0, 0, 0];
    return rects.map(rect => {
        if (x > 0 && x + rect.width > width) {
            [x, y, tallest] = [0, y + tallest + FRAME_GAP, 0];
        }
        const corner = { x, y };
        x += rect.width + FRAME_GAP;
        tallest = Math.max(tallest, rect.height);
        return corner;
    });
}
