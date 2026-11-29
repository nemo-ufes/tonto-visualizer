import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { run } from '../src/main.js';

async function capture(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const writeOut = process.stdout.write;
    const writeErr = process.stderr.write;
    process.stdout.write = (chunk => {
        stdout.push(String(chunk));
        return true;
    }) as typeof process.stdout.write;
    process.stderr.write = (chunk => {
        stderr.push(String(chunk));
        return true;
    }) as typeof process.stderr.write;
    try {
        return { code: await run(argv), stdout: stdout.join(''), stderr: stderr.join('') };
    } finally {
        process.stdout.write = writeOut;
        process.stderr.write = writeErr;
    }
}

test('prints the operating rules without reading a model', async () => {
    const printed = await capture(['--guide']);
    expect(printed.code).toBe(0);
    expect(printed.stderr).toBe('');
    expect(printed.stdout).toContain('tonto.viz.runViewOperation');
    expect(printed.stdout).toContain('--write-view');
    expect(printed.stdout).toContain('package::Name');
    expect(printed.stdout).not.toContain('Choose one target');

    // A target beside the flag must not be drawn, or written, by accident.
    const destination = join(await mkdtemp(join(tmpdir(), 'tonto-view-guide-')), 'unused.tontoview');
    const ignored = await capture(['missing.tonto', '--guide', '--write-view', destination]);
    expect(ignored.code).toBe(0);
    expect(ignored.stdout).toBe(printed.stdout);
    await expect(stat(destination)).rejects.toThrow();
});

test('help points at the guide and does not print it', async () => {
    const help = await capture(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('tonto-view --guide');
    expect(help.stdout).not.toContain('The arrangement belongs to the modeller');
});
