import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { runViewOperation } from '../src/operations.js';

const workspace = join(import.meta.dirname, 'fixtures/university');
const manifest = join(workspace, 'academia.tonto');
const person = 'person::Person';
const child = 'person::Child';

let directory: string;

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tonto-view-test-'));
});
afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
});

test('resolves saved manifest class views and the workspace package overview', async () => {
    const legacy = join(directory, 'academia.classes.tontoview');
    await writeFile(legacy, JSON.stringify({ content: { hidden: [child] } }));
    const classes = await runViewOperation({ target: manifest, view: legacy, format: 'json' });
    expect(classes).toMatchObject({ nodes: expect.arrayContaining([expect.objectContaining({ id: person })]) });
    expect(classes).not.toMatchObject({ nodes: expect.arrayContaining([expect.objectContaining({ id: child })]) });

    const named = join(directory, 'academia.staff.tontoview');
    await runViewOperation({ target: manifest, view: legacy, writeView: named, format: 'json' });
    expect(JSON.parse(await readFile(named, 'utf8')).diagram).toBe('classes');
    const svg = await runViewOperation({ target: manifest, view: named, format: 'svg' });
    expect(svg).toContain(`data-node="${person}"`);
    expect(svg).not.toContain('data-node="package:person"');

    const expanded = await runViewOperation({
        target: workspace, diagram: 'packages', expandedOntologies: ['workspace-ontology:academia'], format: 'json'
    });
    expect(expanded).toMatchObject({ kind: 'packages',
        nodes: expect.arrayContaining([expect.objectContaining({ id: 'workspace-package:academia::person' })]) });
    await expect(runViewOperation({
        target: workspace, diagram: 'packages', expandedOntologies: ['workspace-ontology:unknown']
    })).rejects.toThrow('Ontology has no packages');
});

test('previews edits and saves only explicitly requested changes to an arrangement', async () => {
    const view = join(directory, 'academia.classes.tontoview');
    const edited = join(directory, 'views', 'academia.variant.tontoview');
    const before = JSON.stringify({
        diagram: 'classes',
        nodes: { [person]: { x: 75, y: 90, width: 320 }, [child]: { x: 500, y: 600 } },
        edges: { [`gen:${child}->${person}`]: { points: [{ x: 515, y: 600 }, { x: 395, y: 120 }] } }
    });
    await writeFile(view, before);

    const request = {
        target: manifest, view,
        edit: { layout: { direction: 'RIGHT' as const }, nodes: { [child]: { y: 480 } },
            display: { showExactlyOne: true } }
    };
    const preview = await runViewOperation(request);
    expect(preview).toMatchObject({
        file: {
            nodes: { [person]: { x: 75, y: 90, width: 320 }, [child]: { x: 500, y: 480 } },
            edges: {},
            layout: { direction: 'RIGHT' }
        },
        positions: { [person]: { x: 75, y: 90, width: 320 } },
        drawing: { guides: expect.objectContaining({ 'gen:person::Employee->person::Person': expect.any(Array) }) }
    });
    expect(await readFile(view, 'utf8')).toBe(before);
    await expect(stat(edited)).rejects.toMatchObject({ code: 'ENOENT' });

    await runViewOperation({ ...request, writeView: edited });
    expect(JSON.parse(await readFile(edited, 'utf8'))).toMatchObject({ nodes: { [child]: { y: 480 } } });
    const alternate = { ...request, view: edited, writeView: edited, edit: { arrange: [child] } };
    await runViewOperation(alternate);
    const arranged = JSON.parse(await readFile(edited, 'utf8'));
    expect(arranged.nodes).toEqual({ [person]: { x: 75, y: 90, width: 320 },
        [child]: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }) });
    expect(arranged.nodes[child]).not.toEqual({ x: 500, y: 480 });

    await expect(runViewOperation({ ...request, writeView: edited })).rejects.toThrow('Destination already exists');
    await expect(runViewOperation({ ...alternate, edit: { arrange: ['missing'] } })).rejects.toThrow('outside the view');
    expect(JSON.parse(await readFile(edited, 'utf8'))).toEqual(arranged);
});

test('a fresh view copies its settings and clears hidden IDs and geometry', async () => {
    const view = join(directory, 'academia.classes.tontoview');
    const destination = join(directory, 'academia.fresh.tontoview');
    await writeFile(view, JSON.stringify({
        diagram: 'classes', content: { hidden: [person] },
        nodes: { [child]: { x: 12, y: 20 } },
        display: { fontSize: 'large' }
    }));
    const fresh = await runViewOperation({ target: manifest, view, fresh: true, writeView: destination });
    expect(fresh).toMatchObject({
        file: { display: { fontSize: 'large' }, nodes: {}, edges: {} },
        positions: { [person]: expect.any(Object) }
    });
    expect(JSON.parse(await readFile(destination, 'utf8')).content.hidden).toBeUndefined();
});

test('resizing a fresh node keeps its preview position and permits a custom route', async () => {
    const target = join(workspace, 'Person.tonto');
    const edge = 'gen:person::Employee->person::Person';
    const start = await runViewOperation({ target });
    if (typeof start === 'string' || !('drawing' in start)) {
        throw new Error('Expected drawing details');
    }
    const points = start.drawing.guides[edge]!;
    expect(points.length).toBeGreaterThanOrEqual(2);

    const view = join(directory, 'person.tontoview');
    const resized = await runViewOperation({
        target, writeView: view,
        edit: { nodes: { [person]: { width: 380 } }, edges: { [edge]: { labelOffset: { x: 12, y: -8 } } } }
    });
    expect(resized).toMatchObject({
        positions: {
            [person]: { x: start.positions[person]!.x, y: start.positions[person]!.y, width: 380 },
            [child]: start.positions[child]
        },
        file: { edges: { [edge]: { labelOffset: { x: 12, y: -8 } } } }
    });

    const reset = await runViewOperation({ target, view, edit: {
        nodes: { [person]: { width: null } }, edges: { [edge]: { labelOffset: null } }
    } });
    expect(reset).toMatchObject({ file: { edges: {} } });
    expect(reset).not.toMatchObject({ file: { nodes: { [person]: { width: 380 } } } });
});
