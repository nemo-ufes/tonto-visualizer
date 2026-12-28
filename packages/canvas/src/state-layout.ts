/**
 * Where the states of a file go, and the individuals in each.
 *
 * Every state is a drawing of its own, so each is arranged alone and the
 * frames are then set out like pictures on a page. A state `like` another
 * keeps the other's arrangement: the two are read by comparing them, and what
 * did not change has to be where it was.
 */

import type { ViewEdge, ViewGroup, ViewModel, ViewNode, ViewRelation } from 'tonto-view';
import { autoLayout } from './autolayout.js';
import type { AutoLayoutRequest } from './autolayout.js';
import { stateFrame } from './frames.js';
import type { Rect, Size } from './geometry.js';
import { boundsOf, centerOf, overlaps, segmentHitsRect } from './geometry.js';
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

    // A state nothing of which is placed is arranged with those it is like, or
    // that are like it, unless one of them has its places already.
    const isPlaced = (group: ViewGroup) => group.nodes.some(id => saved[id]);
    for (const family of familiesOf(view.groups.filter(group => !isPlaced(group)))) {
        if (family.length > 1) {
            for (const [id, positions] of await arrangeFamily(view, family, sizes, request)) {
                placed.set(id, positions);
                isFresh.add(id);
            }
        }
    }

    const place = async (group: ViewGroup, pending: ReadonlySet<string>): Promise<Positions> => {
        const known = placed.get(group.id);
        if (known) {
            return known;
        }
        const state = viewOf(view, group);
        let positions: Positions;
        if (isPlaced(group)) {
            positions = placeAmong(state, sizes, saved);
        } else {
            isFresh.add(group.id);
            const base = group.base === undefined ? undefined : byId.get(group.base);
            const seed = base && !pending.has(base.id)
                ? carried(base, group, await place(base, new Set([...pending, group.id]))) : {};
            const like = Object.keys(seed).length > 0 ? placeAmong(state, sizes, seed) : undefined;
            positions = like && isClear(like) ? like : await arrangeOne(state, sizes, request);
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

/** One state's part of the view. */
function viewOf(view: ViewModel, group: ViewGroup): ViewModel {
    const members = new Set(group.nodes);
    return {
        groups: [],
        gensets: [],
        nodes: view.nodes.filter(node => members.has(node.id)),
        edges: view.edges.filter(edge => members.has(edge.source) && members.has(edge.target))
    };
}

async function arrangeOne(
    state: ViewModel, sizes: Record<string, Size>, request: AutoLayoutRequest
): Promise<Positions> {
    const laid = await autoLayout({ ...state, edges: rankedEdges(state) }, sizes, {}, { ...request, groupByPackage: false });
    return besideDerived(state, laid.positions, request.direction);
}

/** The states that are like one another, directly or through others. */
function familiesOf(groups: readonly ViewGroup[]): ViewGroup[][] {
    const byId = new Map(groups.map(group => [group.id, group]));
    const families = new Map<string, ViewGroup[]>();
    for (const group of groups) {
        const seen = new Set([group.id]);
        let root = group;
        for (let base = byId.get(root.base ?? ''); base && !seen.has(base.id); base = byId.get(root.base ?? '')) {
            seen.add(base.id);
            root = base;
        }
        families.set(root.id, [...families.get(root.id) ?? [], group]);
    }
    return [...families.values()];
}

/** How much larger than the largest of them a family may be together before each is arranged by itself. */
const FAMILY_GROWTH = 1.6;

/**
 * States that are like one another, arranged as one and each given its part.
 *
 * Arranging the first and fitting the rest into it left whatever a variant
 * adds with the space nothing else had wanted, far from what it is linked to.
 * Together, an addition has a seat from the start, which is empty in the
 * states without it. With many variants that would be mostly empty seats.
 */
async function arrangeFamily(
    view: ViewModel, family: readonly ViewGroup[], sizes: Record<string, Size>, request: AutoLayoutRequest
): Promise<Array<[string, Positions]>> {
    const nodes = new Map<string, ViewNode>();
    const edges = new Map<string, ViewEdge>();
    const room: Record<string, Size> = {};
    const views = family.map(group => ({ group, state: viewOf(view, group) }));
    for (const { group, state } of views) {
        for (const node of state.nodes) {
            const id = localId(node.id, group);
            const [size, known] = [sizes[node.id]!, room[id]];
            nodes.set(id, { ...node, id });
            room[id] = { width: Math.max(size.width, known?.width ?? 0), height: Math.max(size.height, known?.height ?? 0) };
        }
        for (const edge of state.edges) {
            const [source, target] = [localId(edge.source, group), localId(edge.target, group)];
            const id = [edge.kind, source, target, 'name' in edge ? edge.name : ''].join(' ');
            edges.set(id, {
                ...edge, id, source, target,
                ...(edge.kind === 'relation' && edge.derivedFrom
                    ? { derivedFrom: edge.derivedFrom.map(one => localId(one, group)) } : {})
            });
        }
    }
    if (nodes.size > FAMILY_GROWTH * Math.max(...views.map(({ state }) => state.nodes.length))) {
        return [];
    }
    const together: ViewModel = { groups: [], gensets: [], nodes: [...nodes.values()], edges: [...edges.values()] };
    const at = await arrangeOne(together, room, request);
    return views.map(({ group, state }) => [group.id, Object.fromEntries(state.nodes.map(node => {
        const seat = at[localId(node.id, group)]!;
        const size = sizes[node.id]!;
        return [node.id, { ...size, x: Math.round(seat.x + (seat.width - size.width) / 2), y: seat.y }];
    }))]);
}

const turned = <Edge extends ViewEdge>(edge: Edge): Edge => ({ ...edge, source: edge.target, target: edge.source });

/**
 * Whether a link is between an event and somebody or something in it.
 *
 * Read off the natures, as a relator is. The parts of an event are events.
 */
function takesPart(edge: ViewEdge, nodes: ReadonlyMap<string, ViewNode>): { event: string } | undefined {
    if (edge.kind !== 'relation' || edge.whole) {
        return undefined;
    }
    const isEvent = (id: string) => nodes.get(id)?.kind === 'individual'
        && nodes.get(id)!.natures?.natures.join() === 'events';
    const [source, target] = [isEvent(edge.source), isEvent(edge.target)];
    return source === target ? undefined : { event: source ? edge.source : edge.target };
}

const isRelator = (node: ViewNode | undefined): boolean =>
    node?.kind === 'individual' && node.natures?.natures.length === 1 && node.natures.natures[0] === 'relators';

/**
 * What each relator mediates, by relator: the things it stands between.
 *
 * Read off the natures and not the stereotype, which an unnamed link gives up
 * for its name. A relator that is a whole goes over its parts instead, and a
 * link between two relators says nothing about where either belongs.
 */
function mediatedBy(state: ViewModel): Map<string, ViewRelation[]> {
    const nodes = new Map(state.nodes.map(node => [node.id, node]));
    const found = new Map<string, ViewRelation[]>();
    for (const edge of state.edges) {
        const [source, target] = [isRelator(nodes.get(edge.source)), isRelator(nodes.get(edge.target))];
        if (edge.kind === 'relation' && !edge.whole && source !== target) {
            const relator = source ? edge.source : edge.target;
            found.set(relator, [...found.get(relator) ?? [], edge]);
        }
    }
    return found;
}

/** What an individual is said to be, by which those of a kind are told from the rest. */
const kindOf = (node: ViewNode | undefined): string | undefined =>
    (node?.classifiers?.find(one => !one.isDefined) ?? node?.classifiers?.[0])?.name;

/**
 * The links as they are to rank the drawing.
 *
 * What something is an instance of goes above it, as a superclass does. A
 * relator goes between what it relates: the borrower above it and the bicycle
 * below, or the way the relation derived from it reads. That relation then
 * runs from rank to rank past the relator, which so ends up beside it.
 *
 * Things of one kind stay on one rank, and a relator between two of them goes
 * over the gap. Ranked like the others, three supervisions among three people
 * stacked the people up, and every other line had to find a way past them.
 *
 * An event goes over whoever takes part in it, whichever way the relation
 * reads. Its own parts are under it already, and with the participants over
 * both, a match somebody was in went a rank below one nobody was in.
 */
function rankedEdges(state: ViewModel): ViewEdge[] {
    const nodes = new Map(state.nodes.map(node => [node.id, node]));
    const mediated = mediatedBy(state);
    const founded = state.edges.filter((edge): edge is ViewRelation => edge.kind === 'relation' && !!edge.derivedFrom?.length);
    const sources = new Map(founded.flatMap(edge => edge.derivedFrom!.map(relator => [relator, edge.source] as const)));
    const upper = new Set<ViewEdge>();
    const lower = new Set<ViewEdge>();
    const above = new Set<string>();
    for (const [relator, edges] of mediated) {
        const endOf = (edge: ViewRelation) => edge.source === relator ? edge.target : edge.source;
        const kind = kindOf(nodes.get(sources.get(relator) ?? endOf(edges[0]!)));
        const alike = edges.filter(edge => kindOf(nodes.get(endOf(edge))) === kind);
        const isAmongAlike = alike.length === edges.length;
        for (const edge of edges) {
            const goesUp = !isAmongAlike && alike.includes(edge);
            // The line is to run down: from what is above, or from the relator.
            ((edge.source === relator) === goesUp ? upper : lower).add(edge);
            if (goesUp) {
                above.add(endOf(edge));
            }
        }
    }
    const edges = state.edges
        .filter(edge => !(edge.kind === 'relation' && edge.derivedFrom?.length
            && kindOf(nodes.get(edge.source)) === kindOf(nodes.get(edge.target))))
        .map(edge => {
            const part = takesPart(edge, nodes);
            const isUpward = part ? part.event === edge.target : edge.kind === 'instantiation' || upper.has(edge);
            return isUpward ? turned(edge) : edge;
        });
    const below = halfOfTheTop(edges, above);
    return edges.map(edge => below.has(edge.source) ? turned(edge) : edge);
}

/** Between a derived link and the card of the relator it is beside. */
const BESIDE = 26;

/**
 * Slides each relator just off the straight way of the link derived from it.
 *
 * It was ranked between the two ends, which is where that link runs as well,
 * and the link would go round it with a bend. Along its rank only, and only
 * where there is room.
 */
function besideDerived(state: ViewModel, positions: Positions, direction: AutoLayoutRequest['direction']): Positions {
    const result = { ...positions };
    const axis = direction === 'RIGHT' ? 'y' : 'x';
    for (const edge of state.edges) {
        const [source, target] = [result[edge.source], result[edge.target]];
        if (edge.kind !== 'relation' || !source || !target) {
            continue;
        }
        for (const relator of edge.derivedFrom ?? []) {
            const rect = result[relator];
            if (!rect || !segmentHitsRect(centerOf(source), centerOf(target), rect, BESIDE)) {
                continue;
            }
            const others = Object.entries(result).filter(([id]) => id !== relator).map(([, one]) => one);
            const offsets = Array.from({ length: 40 }, (_, index) => (Math.floor(index / 2) + 1) * 8 * (index % 2 ? 1 : -1));
            const free = offsets.map(offset => ({ ...rect, [axis]: rect[axis] + offset })).find(seat =>
                !segmentHitsRect(centerOf(source), centerOf(target), seat, BESIDE)
                && !others.some(other => overlaps(seat, other, SEAT_STEP)));
            if (free) {
                result[relator] = free;
            }
        }
    }
    return result;
}

/** More than this many side by side are put on two sides of what they are linked to. */
const ONE_ROW = 5;

/**
 * Those to go under the individuals they are linked to, and not over them.
 *
 * A class is one card, and its instances are as many as somebody wrote: the
 * compositions of a small group made one row many times as wide as a panel,
 * with every line slanting in from its ends. Every second one goes below. A
 * whole stays over its parts, and what has relators under it over those.
 */
function halfOfTheTop(edges: readonly ViewEdge[], mediated: ReadonlySet<string>): Set<string> {
    const targets = new Set(edges.map(edge => edge.target));
    const fixed = new Set(edges.filter(edge => edge.kind !== 'relation' || edge.whole).map(edge => edge.source));
    const top = [...new Set(edges.map(edge => edge.source))]
        .filter(id => !targets.has(id) && !fixed.has(id) && !mediated.has(id));
    return new Set(top.length > ONE_ROW ? top.filter((_, index) => index % 2 === 1) : []);
}

/**
 * The placed ones where they are, and the rest beside what they are linked
 * to -- a relator between what it relates, if that is all there already.
 */
function placeAmong(state: ViewModel, sizes: Record<string, Size>, saved: Positions): Positions {
    const seats: Record<string, { x: number; y: number }> = cornersOf(saved);
    const taken = state.nodes.flatMap(node => saved[node.id] ? [{ ...saved[node.id]!, ...sizes[node.id]! }] : []);
    for (const [relator, edges] of mediatedBy(state)) {
        const ends = [...new Set(edges.map(edge => edge.source === relator ? edge.target : edge.source))];
        if (seats[relator] || ends.length < 2 || !ends.every(id => saved[id])) {
            continue;
        }
        const size = sizes[relator]!;
        const seat = seatBetween(ends.map(id => ({ ...saved[id]!, ...sizes[id]! })), size, taken);
        if (seat) {
            seats[relator] = seat;
            taken.push(seat);
        }
    }
    return placeNewNodes(state, sizes, seats);
}

/** How far from the middle a relator may be and still be read as between. */
const SEAT_REACH = 160;
const SEAT_STEP = 20;

/** The free place nearest the middle of these, or nothing within reach. */
function seatBetween(ends: readonly Rect[], size: Size, taken: readonly Rect[]): Rect | undefined {
    const middle = ends.map(centerOf).reduce(
        (sum, at) => ({ x: sum.x + at.x / ends.length, y: sum.y + at.y / ends.length }), { x: 0, y: 0 });
    const offsets: Array<{ x: number; y: number }> = [];
    for (let x = -SEAT_REACH; x <= SEAT_REACH; x += SEAT_STEP) {
        for (let y = -SEAT_REACH; y <= SEAT_REACH; y += SEAT_STEP) {
            offsets.push({ x, y });
        }
    }
    return offsets.sort((one, other) => Math.hypot(one.x, one.y) - Math.hypot(other.x, other.y))
        .map(offset => ({
            x: Math.round(middle.x + offset.x - size.width / 2), y: Math.round(middle.y + offset.y - size.height / 2), ...size
        }))
        .find(seat => !taken.some(rect => overlaps(seat, rect, SEAT_STEP)));
}

/** Places alone. A card is as large as what it holds now, whatever it held when it was placed. */
function cornersOf(positions: Positions): Record<string, { x: number; y: number }> {
    return Object.fromEntries(Object.entries(positions).map(([id, { x, y }]) => [id, { x, y }]));
}

/** What the individual is called in any of the states: ids differ only in the state they start with. */
const localId = (id: string, of: ViewGroup): string => id.slice(of.id.length - 'state:'.length + 1);

/** The base's places, for what the state has of the same. */
function carried(base: ViewGroup, group: ViewGroup, positions: Positions): Positions {
    const members = new Map(group.nodes.map(id => [localId(id, group), id]));
    return Object.fromEntries(Object.entries(positions).flatMap(([id, rect]) => {
        const own = members.get(localId(id, base));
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
