import { describe, expect, test } from 'vitest';
import type { DisplayOptions, StateVerdict, ViewModel, ViewNode, ViewRelation } from 'tonto-view';
import { defaultStateDisplayOptions } from 'tonto-view';
import type { Positions, Rect } from '../src/index.js';
import { autoLayout, fontMetrics, groupBoxes, nodeLabel, overlaps, placeStates, render, segmentHitsRect, sizeOf } from '../src/index.js';

const display: DisplayOptions = defaultStateDisplayOptions;

const individual = (id: string, type: string, more: Partial<ViewNode> = {}): ViewNode => ({
    id, kind: 'individual', name: id.split('/')[1]!, classifiers: [{ name: type }],
    color: '#FF99A3', isExternal: false, attributes: [], ...more
});

const link = (source: string, name: string, target: string, more: Partial<ViewRelation> = {}): ViewRelation => ({
    kind: 'relation', id: `${source}-${name}-${target}`, source, target, name,
    sourceEnd: { isConst: false, isAddOnly: false }, targetEnd: { isConst: false, isAddOnly: false }, ...more
});

function state(name: string, verdict: StateVerdict, extra: ViewNode[] = [], base?: string): ViewModel {
    const nodes = [individual(`${name}/L1`, 'Loan'), individual(`${name}/Ana`, 'Person'),
        individual(`${name}/Blue`, 'Bicycle'), ...extra];
    return {
        kind: 'states',
        groups: [{
            id: `state:${name}`, kind: 'state', name, isExternal: false, nodes: nodes.map(node => node.id), verdict,
            ...(verdict === 'fails' ? { findings: ['dueLater fails for L1 & nobody "else".', 'Another.'] } : {}),
            ...(base ? { base: `state:${base}` } : {})
        }],
        nodes,
        edges: [link(`${name}/L1`, 'borrower', `${name}/Ana`), link(`${name}/L1`, 'bike', `${name}/Blue`),
            ...extra.map(node => link(`${name}/L1`, 'other', node.id))],
        gensets: []
    };
}

const together = (...views: ViewModel[]): ViewModel => ({
    kind: 'states', gensets: [],
    groups: views.flatMap(view => view.groups), nodes: views.flatMap(view => view.nodes), edges: views.flatMap(view => view.edges)
});
const sizesOf = (view: ViewModel) => Object.fromEntries(view.nodes.map(node => [node.id, sizeOf(node, display)]));
const framesOf = (view: ViewModel, positions: Positions): Rect[] =>
    groupBoxes(view, positions, fontMetrics(display)).map(group => group.rect);
const apart = (rects: Rect[]) =>
    rects.every((one, index) => rects.slice(index + 1).every(other => !overlaps(one, other)));

describe('an individual', () => {
    test('is written with what it is an instance of', () => {
        const ana = individual('Monday/Ana', 'Person', { classifiers: [{ name: 'Person' }, { name: 'Borrower', isDefined: true }] });
        expect(nodeLabel(ana, display)).toBe('Ana : Person, /Borrower');
        expect(nodeLabel(individual('Monday/', 'Loan'), display)).toBe(': Loan');
    });

    test('says that it is gone, in the word a state has for that', () => {
        const ana = individual('A/Ana', 'Person', { hasCeased: true });
        expect(nodeLabel(ana, display)).toBe('former Ana : Person');
        const view = together({ ...state('A', 'satisfies'), nodes: [ana], edges: [] });
        const { svg } = render({ view, positions: { 'A/Ana': { x: 0, y: 0, width: 160, height: 40 } }, display });
        expect(svg).toMatch(/class="tv-node tv-former"[^>]*><title>No longer exists\.</);
    });

    test('is round where a class is not, and holds its values', () => {
        const node = individual('A/Ana', 'Person', {
            values: [{ name: 'birthYear', values: ['1990'] }, { name: 'age', values: ['36'], isComputed: true }]
        });
        const view = together({ ...state('A', 'satisfies'), nodes: [node], edges: [] });
        const { svg } = render({ view, positions: { 'A/Ana': { x: 0, y: 0, width: 160, height: 70 } }, display });
        expect(svg).toMatch(/data-node="A\/Ana"[^]*?rx="10"/);
        expect(svg).toContain('birthYear = 1990');
        expect(svg).toContain('/age = 36');
        const without = render({
            view, positions: { 'A/Ana': { x: 0, y: 0, width: 160, height: 70 } }, display: { ...display, showAttributes: false }
        });
        expect(without.svg).not.toContain('birthYear');
    });
});

describe('the frame of a state', () => {
    const draw = async (view: ViewModel) => render({
        view, positions: (await autoLayout(view, sizesOf(view), {})).positions,
        display: { ...display, showPackageGroups: false }
    }).svg;

    test('says how it came out in words as well as in colour', async () => {
        const words: Array<[StateVerdict, string]> = [['satisfies', 'satisfies'], ['fails', 'fails'],
            ['violates-as-expected', 'violates as expected'], ['counterexample', 'counterexample'], ['unchecked', 'not checked']];
        for (const [verdict, label] of words) {
            const svg = await draw(state('Monday', verdict));
            expect(svg).toContain(`data-verdict="${verdict}"`);
            expect(svg).toContain(`>${label}</tspan>`);
        }
    });

    test('shows the first finding and counts the rest', async () => {
        const svg = await draw(state('Monday', 'fails'));
        expect(svg).toContain('dueLater fails for L1 &amp; nobody &quot;else&quot;. (+1)');
    });

    test('is wide enough for its title', () => {
        const view = state('AStateWithAnUncommonlyLongNameForOneSmallIndividual', 'violates-as-expected');
        const only = { ...view, nodes: view.nodes.slice(0, 1), edges: [] };
        const [frame] = framesOf(only, { [only.nodes[0]!.id]: { x: 0, y: 0, width: 60, height: 30 } });
        expect(frame!.width).toBeGreaterThan(400);
    });

    test('keeps the diamond at the whole', async () => {
        const view = state('A', 'satisfies');
        view.edges.push(link('A/Blue', 'hasWheel', 'A/front', { whole: 'source' }));
        view.nodes.push(individual('A/front', 'Wheel'));
        view.groups[0]!.nodes.push('A/front');
        expect(await draw(view)).toMatch(/data-edge="A\/Blue-hasWheel-A\/front">[^]*?<polygon class="tv-marker"/);
    });
});

describe('placing states', () => {
    test('keeps every frame clear of the others', async () => {
        const view = together(state('A', 'satisfies'), state('B', 'fails'), state('C', 'unchecked'), state('D', 'satisfies'));
        const { positions } = await autoLayout(view, sizesOf(view), {});
        expect(Object.keys(positions)).toHaveLength(view.nodes.length);
        expect(apart(framesOf(view, positions))).toBe(true);
    });

    test('puts a state like another in the same arrangement', async () => {
        const view = together(state('A', 'satisfies'), state('B', 'fails', [individual('B/Bo', 'Person', { change: 'added' })], 'A'));
        const at = await placeStates(view, sizesOf(view), {});
        const between = (one: string, other: string) => [at[other]!.x - at[one]!.x, at[other]!.y - at[one]!.y];
        expect(between('B/L1', 'B/Ana')).toEqual(between('A/L1', 'A/Ana'));
        expect(between('B/L1', 'B/Blue')).toEqual(between('A/L1', 'A/Blue'));
    });

    test('survives states that are like each other', async () => {
        const [a, b] = [state('A', 'unchecked', [], 'B'), state('B', 'unchecked', [], 'A')];
        const view = together(a, b);
        expect(Object.keys(await placeStates(view, sizesOf(view), {}))).toHaveLength(6);
    });

    test('moves nothing when an individual or a state is added', async () => {
        const before = state('A', 'satisfies');
        const placed = await placeStates(before, sizesOf(before), {});
        const after = together(state('A', 'satisfies', [individual('A/Bo', 'Person')]), state('B', 'satisfies'));
        const now = await placeStates(after, sizesOf(after), placed);
        for (const id of Object.keys(placed)) {
            expect(now[id]).toEqual(placed[id]);
        }
        expect(apart(framesOf(after, now))).toBe(true);
    });

    test('moves whole frames when one has grown over another, unless told not to', async () => {
        const view = together(state('A', 'satisfies'), state('B', 'satisfies'));
        const placed = await placeStates(view, sizesOf(view), {});
        const dragged = { ...placed, 'A/Ana': { ...placed['B/Ana']! } };
        const now = await placeStates(view, sizesOf(view), dragged);
        expect(apart(framesOf(view, now))).toBe(true);
        expect(now['B/Ana']!.x - now['B/L1']!.x).toBe(placed['B/Ana']!.x - placed['B/L1']!.x);
        expect(await placeStates(view, sizesOf(view), dragged, {}, true)).toEqual(dragged);
    });

    const loan = (id: string) => individual(id, 'Loan', { natures: { natures: ['relators'], origin: 'classification' } });
    const middle = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

    function lending(...more: ViewRelation[]): ViewModel {
        const view = state('A', 'satisfies');
        view.nodes[0] = loan('A/L1');
        view.edges.push(...more);
        return view;
    }

    test('keeps events on one rank, whether or not somebody is said to be in them', async () => {
        const event = (id: string) => individual(id, 'Match', { natures: { natures: ['events'], origin: 'classification' } });
        const whole = { whole: 'source' as const };
        const view = { ...state('A', 'satisfies'),
            nodes: [event('A/Cup'), event('A/M1'), event('A/M2'), event('A/P1'), event('A/P2'), individual('A/Ana', 'Person')],
            edges: [link('A/Cup', 'matches', 'A/M1', whole), link('A/Cup', 'matches', 'A/M2', whole),
                link('A/M1', 'parts', 'A/P1', whole), link('A/M2', 'parts', 'A/P2', whole),
                link('A/Ana', 'in', 'A/M1'), link('A/Ana', 'in', 'A/P1'), link('A/Ana', 'in', 'A/P2')] };
        view.groups = [{ ...view.groups[0]!, nodes: view.nodes.map(node => node.id) }];
        const at = await placeStates(view, sizesOf(view), {});
        expect(at['A/M1']!.y).toBe(at['A/M2']!.y);
        expect(at['A/P1']!.y).toBe(at['A/P2']!.y);
        expect(at['A/Ana']!.y).toBeGreaterThan(at['A/P1']!.y);
    });

    test('puts a relator between what it relates', async () => {
        const view = lending();
        const at = await placeStates(view, sizesOf(view), {});
        expect(middle(at['A/L1']!).y).toBeGreaterThan(middle(at['A/Ana']!).y);
        expect(middle(at['A/L1']!).y).toBeLessThan(middle(at['A/Blue']!).y);
    });

    test('puts a relator beside the link derived from it, which runs straight', async () => {
        const view = lending(link('A/Ana', 'borrows', 'A/Blue', { isDefined: true, derivedFrom: ['A/L1'] }));
        for (const direction of ['DOWN', 'RIGHT'] as const) {
            const at = await placeStates(view, sizesOf(view), {}, { direction });
            expect(segmentHitsRect(middle(at['A/Ana']!), middle(at['A/Blue']!), at['A/L1']!)).toBe(false);
            const drawn = render({ view, positions: at, display, direction });
            expect(drawn.paths['A/Ana-borrows-A/Blue']).toHaveLength(2);
        }
    });

    test('keeps people on one rank whatever relates them to each other', async () => {
        const view = lending(link('A/S1', 'supervisee', 'A/Ana'), link('A/S1', 'overseer', 'A/Bo'),
            link('A/S2', 'supervisee', 'A/Bo'), link('A/S2', 'overseer', 'A/Cy'));
        const more = [loan('A/S1'), loan('A/S2'), individual('A/Bo', 'Person'), individual('A/Cy', 'Person')];
        view.nodes.push(...more);
        view.groups[0]!.nodes.push(...more.map(node => node.id));
        const at = await placeStates(view, sizesOf(view), {});
        expect(new Set(['A/Ana', 'A/Bo', 'A/Cy'].map(id => at[id]!.y)).size).toBe(1);
    });

    test('seats a relator added later between what it relates', async () => {
        const before = lending();
        before.nodes.push(individual('A/Bo', 'Person'));
        before.groups[0]!.nodes.push('A/Bo');
        const placed = await placeStates(before, sizesOf(before), {});
        const after = { ...before, nodes: [...before.nodes, loan('A/L2')],
            groups: [{ ...before.groups[0]!, nodes: [...before.groups[0]!.nodes, 'A/L2'] }],
            edges: [...before.edges, link('A/L2', 'borrower', 'A/Bo'), link('A/L2', 'bike', 'A/Blue')] };
        const at = await placeStates(after, sizesOf(after), placed);
        const [seat, bo, blue] = [middle(at['A/L2']!), middle(at['A/Bo']!), middle(at['A/Blue']!)];
        expect(Math.hypot(seat.x - (bo.x + blue.x) / 2, seat.y - (bo.y + blue.y) / 2)).toBeLessThan(170);
        expect(at['A/Bo']).toEqual(placed['A/Bo']);
    });

    test('sets many over the same two things on two sides of them', async () => {
        const view = state('A', 'satisfies');
        const loans = Array.from({ length: 8 }, (_, index) => individual(`A/M${index}`, 'Loan'));
        view.nodes.push(...loans);
        view.groups[0]!.nodes.push(...loans.map(node => node.id));
        view.edges.push(...loans.flatMap(node => [link(node.id, 'borrower', 'A/Ana'), link(node.id, 'bike', 'A/Blue')]));
        const at = await placeStates(view, sizesOf(view), {});
        const above = loans.filter(node => at[node.id]!.y < at['A/Ana']!.y).length;
        expect(above).toBe(4);
    });
});
