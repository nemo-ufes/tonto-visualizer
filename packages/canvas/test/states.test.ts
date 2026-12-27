import { describe, expect, test } from 'vitest';
import type { DisplayOptions, StateVerdict, ViewModel, ViewNode, ViewRelation } from 'tonto-view';
import { defaultStateDisplayOptions } from 'tonto-view';
import type { Positions, Rect } from '../src/index.js';
import { autoLayout, fontMetrics, groupBoxes, nodeLabel, overlaps, placeStates, render, sizeOf } from '../src/index.js';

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

    test('sets many relators on two sides of what they mediate', async () => {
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
