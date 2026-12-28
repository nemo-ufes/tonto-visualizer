import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, test } from 'vitest';
import type { StateOptions, ViewModel, ViewRelation } from '../src/index.js';
import { deriveStates, keepingReadable, stateAlone } from '../src/index.js';
import { isStateDocument, ViewSession } from '../src/session.js';

const folder = resolve(import.meta.dirname, 'fixtures/shop');
const file = resolve(folder, 'Week.state');
const uri = pathToFileURL(file).toString();
/** Two states that do not come out, which a fixture may not have: every one of those validates. */
const FAILING = `
state Tuesday like Monday {
    individual L2: Loan { borrower = Bo, bike = Red, lentOn = date "2026-05-05", dueOn = date "2026-05-01" }
}

state Broken of shop {
    individual Cy: Persn
}
`;

const text = readFileSync(file, 'utf8') + FAILING;

const session = new ViewSession({ workspace: [folder] });

async function draw(options: Partial<StateOptions> = {}, content = text): Promise<ViewModel> {
    await session.models();
    return deriveStates({ states: await session.states(uri, content), relationAt: session.relations(), options });
}

const links = (view: ViewModel) => view.edges.filter((edge): edge is ViewRelation => edge.kind === 'relation');
const node = (view: ViewModel, id: string) => view.nodes.find(one => one.id === id)!;

describe('a file of states', () => {
    let view: ViewModel;
    beforeAll(async () => {
        view = await draw();
    });

    test('is told from a model by its name', () => {
        expect(isStateDocument(uri)).toBe(true);
        expect(isStateDocument('file:///shop.tonto')).toBe(false);
    });

    test('is a group for each state, with how it came out', () => {
        expect(view.kind).toBe('states');
        expect(view.groups.map(group => [group.name, group.verdict])).toEqual([
            ['Monday', 'satisfies'],
            ['Late', 'violates-as-expected'],
            // It breaks no axiom: what it refutes is a conjecture.
            ['Two', 'counterexample'],
            ['Empty', 'satisfies'],
            ['Tuesday', 'fails'],
            ['Broken', 'unchecked']
        ]);
        expect(view.groups[0]!.documentation).toBe('One loan, as the shop wrote it down.');
        expect(view.groups[4]!.findings![0]).toContain('dueLater fails for L2');
    });

    test('says what an individual is an instance of, and what of that is computed', () => {
        const ana = node(view, 'Monday/Ana');
        expect(ana.name).toBe('Ana');
        expect(ana.classifiers).toEqual([{ name: 'Person' }, { name: 'Borrower', isDefined: true }]);
        expect(ana.values).toEqual([{ name: 'birthYear', values: ['1990'] }]);
        // An object and a relator, each in the full tone of its nature.
        expect([ana.color, node(view, 'Monday/L1').color]).toEqual(['#FF99A3', '#99FF99']);
    });

    test('says who no longer exists, and does not take what they were for computed', async () => {
        const gone = await draw({}, 'state Later of shop {\n    former individual Ana: Person\n    individual Bo: Person { birthYear = 1985 }\n}\n');
        expect(gone.groups[0]!.findings).toBeUndefined();
        expect(node(gone, 'Later/Ana')).toMatchObject({ hasCeased: true, classifiers: [{ name: 'Person' }], color: '#FF99A3' });
        expect(node(gone, 'Later/Bo').hasCeased).toBeUndefined();
    });

    test('names a link by the relation, or by the end it leads to', () => {
        const monday = links(stateAlone(view, 'state:Monday'))
            .map(edge => [edge.source, edge.name, edge.target, edge.whole]);
        expect(monday).toEqual(expect.arrayContaining([
            ['Monday/L1', 'borrower', 'Monday/Ana', undefined],
            ['Monday/L1', 'bike', 'Monday/Blue', undefined],
            ['Monday/Blue', 'hasWheel', 'Monday/front', 'source']
        ]));
        expect(monday).toHaveLength(4);
        expect(links(view).every(edge => !edge.sourceEnd.cardinality && !edge.targetEnd.cardinality)).toBe(true);
    });

    test('draws links that follow from definitions only when asked', async () => {
        const borrows = (one: ViewModel) => links(one).filter(edge => edge.name === 'borrows');
        expect(borrows(view)).toEqual([]);
        const computed = borrows(await draw({ showComputed: true }));
        expect(computed.length).toBeGreaterThan(0);
        expect(computed.every(edge => edge.isDefined)).toBe(true);
        // And each says which loan it is there because of.
        expect(computed.find(edge => edge.source === 'Monday/Ana')).toMatchObject({
            target: 'Monday/Blue', derivedFrom: ['Monday/L1']
        });
    });

    test('marks whom a finding is about, and whether it was expected', () => {
        expect(node(view, 'Tuesday/L2').concern).toMatchObject({ isExpected: false });
        expect(node(view, 'Late/L2').concern).toMatchObject({ isExpected: true });
        expect(node(view, 'Two/Ana').concern).toMatchObject({ isExpected: true });
        expect(node(view, 'Monday/L1').concern).toBeUndefined();
    });

    test('marks what a state adds to the one it is like, and draws what it leaves out', async () => {
        expect(node(view, 'Tuesday/L2').change).toBe('added');
        expect(node(view, 'Tuesday/L1').change).toBeUndefined();
        expect(node(view, 'Late/rear').change).toBe('removed');
        expect(links(view).filter(edge => edge.change === 'removed').map(edge => edge.target)).toEqual(['Late/rear']);
        const plain = await draw({ showDifferences: false });
        expect(node(plain, 'Late/rear')).toBeUndefined();
        expect(plain.nodes.some(one => one.change)).toBe(false);
    });

    test('gives a state with nothing in it something to be framed', () => {
        expect(node(view, 'Empty/')).toMatchObject({ kind: 'note', name: 'No individuals' });
    });

    test('has no id twice, and no line without its ends', () => {
        const ids = view.nodes.map(one => one.id);
        expect(new Set(ids).size).toBe(ids.length);
        const edges = view.edges.map(one => one.id);
        expect(new Set(edges).size).toBe(edges.length);
        expect(view.edges.every(edge => ids.includes(edge.source) && ids.includes(edge.target))).toBe(true);
    });

    test('is narrowed to one state, and is whole again when that is gone', () => {
        const alone = stateAlone(view, 'state:Late');
        expect(alone.groups.map(group => group.name)).toEqual(['Late']);
        expect(alone.nodes.every(one => one.id.startsWith('Late/'))).toBe(true);
        expect(stateAlone(view, 'state:Gone')).toBe(view);
    });

    test('keeps what it last read of a state that cannot be read', async () => {
        const broken = await draw({}, text.replace('individual L2: Loan', 'individual L2: '));
        const after = keepingReadable(view, broken);
        const late = after.groups.find(group => group.name === 'Late')!;
        expect(late.verdict).toBe('unchecked');
        expect(node(after, 'Late/Ana')).toBeDefined();
        expect(after.groups[0]!.verdict).toBe('satisfies');

        const nothing: ViewModel = {
            ...view,
            groups: view.groups.map(group => ({ ...group, verdict: 'unchecked' as const, nodes: [`${group.name}/`] })),
            nodes: view.groups.map(group => ({
                id: `${group.name}/`, kind: 'note' as const, name: '', color: '', isExternal: false, attributes: []
            })),
            edges: []
        };
        const kept = keepingReadable(view, nothing);
        expect(kept.nodes.filter(one => one.kind === 'individual')).toHaveLength(
            view.nodes.filter(one => one.kind === 'individual').length);
        expect(kept.edges).toHaveLength(view.edges.length);
        expect(kept.nodes.some(one => one.concern)).toBe(false);
    });
});

describe('the examples of the language', () => {
    const example = async (path: string) => {
        const target = resolve(import.meta.dirname, '../../../vendor/tonto/docs/examples', path);
        const of = new ViewSession({ workspace: [resolve(target, '..')] });
        await of.models();
        const states = await of.states(pathToFileURL(target).toString(), readFileSync(target, 'utf8'));
        return deriveStates({ states, relationAt: of.relations() });
    };

    test('draw a type a state introduces as a class, with its instances', async () => {
        const view = await example('fleet/S1.state');
        expect(node(view, 'S1/RoadBike')).toMatchObject({
            kind: 'class', stereotype: 'subkind', classifiers: [{ name: 'BikeStyle' }], isExternal: false
        });
        expect(view.edges).toContainEqual(expect.objectContaining(
            { kind: 'instantiation', source: 'S1/bike41', target: 'S1/RoadBike' }));
    });

    test('draw an individual without a name', async () => {
        const view = await example('surgery/Tuesday.state');
        const supervisions = view.nodes.filter(one => one.classifiers?.[0]?.name === 'Supervision');
        expect(supervisions).toHaveLength(3);
        expect(supervisions.every(one => one.name === '')).toBe(true);
    });
});
