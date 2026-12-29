import type { Model } from './language.js';
import type { ContentOptions } from './options.js';
import { packagesInScope } from './options.js';
import type { OntologyOutline, WorkspaceOntology } from './outline.js';
import { derivePackages, deriveWorkspacePackages } from './outline.js';
import type { ViewDiagram, ViewFile } from './viewfile.js';
import type { DeriveInput } from './derive.js';
import { derive, PackageNames } from './derive.js';

interface DiagramSource {
    models: Model[];
    focused: Model[];
    outline?: OntologyOutline;
    workspaceOntologies?: WorkspaceOntology[];
    documentation: (node: object) => string | undefined;
    axioms?: DeriveInput['axioms'];
}

export function diagramSource({
    models, focused, outline, workspaceOntologies, documentation, axioms
}: DiagramSource) {
    const names = new PackageNames(models);
    const namesOf = (some: Model[]) => [...new Set(some.flatMap(model => model.packages
        .map(one => names.of(one)).filter((name): name is string => name !== undefined)))];
    const focusPackages = namesOf(focused);
    const ontologyPackages = outline?.packages.filter(one => one.available)
        .map(one => names.inOntology(outline.name, one.name));
    const availablePackages = ontologyPackages ?? namesOf(models).sort();
    function contentFor(content: ContentOptions): ContentOptions {
        return {
            ...content,
            includedPackages: packagesInScope(content, {
                file: ontologyPackages ?? focusPackages,
                workspace: availablePackages
            })
        };
    }
    return {
        availablePackages,
        contentFor,
        catalog(diagram: ViewDiagram, content: ContentOptions, expandedOntologies?: ReadonlySet<string>) {
            if (diagram === 'packages') {
                if (outline) {
                    return derivePackages(outline);
                }
                if (workspaceOntologies) {
                    return deriveWorkspacePackages(workspaceOntologies, expandedOntologies);
                }
            }
            return derive({
                models,
                ...(focusPackages[0] ? { focus: focusPackages[0] } : {}),
                documentation,
                axioms,
                options: { ...contentFor(content), hidden: [], derivedMaterialMode: 'both' }
            });
        }
    };
}

/** Before the file carried a diagram kind, a manifest's classes view was named `classes`. */
export function diagramOfView(
    file: Pick<ViewFile, 'diagram'>, name: string | undefined, fallback: ViewDiagram = 'packages'
): ViewDiagram {
    return file.diagram ?? (name === 'classes' ? 'classes' : fallback);
}
