import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ViewDiagram, ViewFile } from 'tonto-view';
import { diagramOfView, diagramSource, emptyViewFile, freshView, readViewFile } from 'tonto-view';
import { modelRoot, ViewSession } from 'tonto-view/session';
import { render } from './render.js';
import { darkTheme, lightTheme } from './theme.js';
import type { ViewEdit } from './view-operations.js';
import { editView } from './view-operations.js';

export type { ViewEdit } from './view-operations.js';
export { validateViewEdit } from './view-operations.js';

export interface ViewOperation {
    target: string;
    view?: string;
    diagram?: ViewDiagram;
    fresh?: boolean;
    expandedOntologies?: string[];
    edit?: ViewEdit;
    format?: 'json' | 'inspect' | 'svg';
    dark?: boolean;
    writeView?: string;
    output?: string;
    replace?: boolean;
}

export interface ViewOperationHost {
    /** The editor can supply the current text of documents it is drawing. */
    buffers?: Iterable<{ uri: string; text: string }>;
    activeView?: {
        path: string;
        file: ViewFile;
        expandedOntologies?: Iterable<string>;
        save: (file: ViewFile, write: () => Promise<void>) => Promise<void>;
    };
}

export async function runViewOperation(request: ViewOperation, host: ViewOperationHost = {}) {
    if (!request || typeof request.target !== 'string' || request.target.length === 0) {
        throw new Error('A model file or workspace directory is required');
    }
    if (request.diagram !== undefined && request.diagram !== 'packages' && request.diagram !== 'classes') {
        throw new Error('Diagram kind must be packages or classes');
    }
    const format = request.format ?? 'inspect';
    if (format !== 'json' && format !== 'inspect' && format !== 'svg') {
        throw new Error('Format must be json, inspect, or svg');
    }
    const target = resolve(request.target);
    const directory = (await stat(target)).isDirectory();
    if (!directory && !/\.tonto$/i.test(target)) {
        throw new Error('Target must be a .tonto model or a workspace directory');
    }
    const input = request.view === undefined ? undefined : resolve(request.view);
    const destination = request.writeView === undefined
        ? undefined : await resolveDestination(request.writeView, '.tontoview', 'View destination');
    const output = request.output === undefined
        ? undefined : await resolveDestination(request.output, format === 'svg' ? '.svg' : '.json', 'Output');
    const active = host.activeView;
    const activePath = active ? await outputPath(resolve(active.path)) : undefined;
    const resolvedInput = input ? await outputPath(input) : undefined;
    const fromActive = active !== undefined && resolvedInput === activePath;
    const savedText = resolvedInput
        ? await readFile(resolvedInput, 'utf8').catch(error => {
            if (!fromActive || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
            return undefined;
        })
        : undefined;
    const saved = fromActive ? active.file
        : savedText === undefined ? emptyViewFile() : readViewFile(JSON.parse(savedText));
    const sameView = destination !== undefined && destination === resolvedInput;
    if (destination && !sameView && !request.replace) {
        await requireMissing(destination);
    }
    if (output && !request.replace) {
        await requireMissing(output);
    }
    const root = directory ? target : modelRoot(target);
    const session = new ViewSession({ workspace: [root] });
    for (const buffer of host.buffers ?? []) {
        const path = relative(root, fileURLToPath(buffer.uri));
        if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
            await session.update(buffer.uri, buffer.text);
        }
    }
    const models = await session.models();
    const uri = pathToFileURL(target).toString();
    const outline = directory ? undefined : await session.outline(uri);
    const oldClassName = input && basename(input) === basename(target).replace(/\.tonto$/i, '') + '.classes.tontoview'
        ? 'classes' : undefined;
    const diagram = request.diagram ?? diagramOfView(saved, oldClassName, outline ? 'packages' : 'classes');
    if (diagram === 'packages' && !directory && !outline && request.diagram === 'packages') {
        throw new Error('A package diagram needs a bundled ontology manifest or a workspace directory');
    }
    const resolvedDiagram = directory || outline ? diagram : 'classes';
    if (request.expandedOntologies !== undefined && (!Array.isArray(request.expandedOntologies)
        || !request.expandedOntologies.every(id => typeof id === 'string')
        || !directory || resolvedDiagram !== 'packages')) {
        throw new Error('Expanded ontology IDs require a workspace package diagram');
    }
    const expanded = new Set(request.expandedOntologies ?? (fromActive ? active.expandedOntologies : undefined));
    const focused = directory ? models : await session.modelsOf(uri, models);
    const workspaceOntologies = directory && resolvedDiagram === 'packages'
        ? await session.workspaceOntologies(models) : undefined;
    const source = diagramSource({
        models, focused: focused.length > 0 ? focused : models, outline, workspaceOntologies,
        documentation: session.documentation()
    });
    if (request.expandedOntologies) {
        const collapsed = source.catalog('packages', saved.content);
        const expandable = new Set(collapsed.nodes.filter(node => node.hasPackages).map(node => node.id));
        for (const id of request.expandedOntologies) {
            if (!expandable.has(id)) {
                throw new Error(`Ontology has no packages to expand: ${id}`);
            }
        }
    }
    const base = { ...(request.fresh ? freshView(saved) : saved), diagram: resolvedDiagram };
    const result = await editView(base, request.edit === undefined ? {} : request.edit,
        content => source.catalog(resolvedDiagram, content, expanded), format !== 'json');
    const drawing = format === 'json' ? undefined : render({
        view: result.view,
        positions: result.positions,
        routes: result.routes,
        display: result.file.display,
        direction: result.file.layout.direction,
        theme: request.dark ? darkTheme : lightTheme
    });
    const data = format === 'svg' ? drawing!.svg : format === 'json' ? result.view : {
        ...result, drawing: { bounds: drawing!.bounds, guides: drawing!.guides, paths: drawing!.paths }
    };

    if (destination) {
        const write = () => writeOutput(destination, outputText(result.file),
            request.replace === true || (sameView && savedText !== undefined),
            sameView ? savedText : undefined);
        if (active && destination === activePath) {
            await active.save(result.file, write);
        } else {
            await write();
        }
    }
    if (output) {
        await writeOutput(output, outputText(data), request.replace === true);
    }
    return data;
}

export function outputText(data: unknown): string {
    return (typeof data === 'string' ? data : JSON.stringify(data, undefined, 2)) + '\n';
}

function pathWithSuffix(path: string, suffix: string, label: string): string {
    if (typeof path !== 'string' || !path.toLowerCase().endsWith(suffix)) {
        throw new Error(`${label} must end in ${suffix}`);
    }
    return resolve(path);
}

/** Resolve the nearest existing ancestor so two names for one file compare as one. */
async function outputPath(path: string): Promise<string> {
    try {
        return await realpath(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
        return join(await outputPath(dirname(path)), basename(path));
    }
}

async function resolveDestination(path: string, suffix: string, label: string): Promise<string> {
    const destination = await outputPath(pathWithSuffix(path, suffix, label));
    return pathWithSuffix(destination, suffix, label);
}

async function requireMissing(path: string): Promise<void> {
    try {
        await stat(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return;
        }
        throw error;
    }
    throw new Error(`Destination already exists: ${path}. Use explicit replacement to overwrite it.`);
}

async function writeOutput(path: string, text: string, replace: boolean, expected?: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temporary = join(dirname(path), `.tonto-view-${randomUUID()}.tmp`);
    try {
        await writeFile(temporary, text, { flag: 'wx' });
        if (expected !== undefined && await readFile(path, 'utf8') !== expected) {
            throw new Error(`The view changed while the operation was running: ${path}`);
        }
        if (replace) {
            await rename(temporary, path);
        } else {
            await link(temporary, path);
        }
    } finally {
        await rm(temporary, { force: true });
    }
}
