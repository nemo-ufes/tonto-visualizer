import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { run } from '../src/main.js';

const file = resolve(import.meta.dirname, '../../view/test/fixtures/shop/Week.state');

async function capture(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const written = { stdout: '', stderr: '' };
    const spies = (['stdout', 'stderr'] as const).map(name =>
        vi.spyOn(process[name], 'write').mockImplementation(chunk => {
            written[name] += String(chunk);
            return true;
        }));
    try {
        return { code: await run(argv), ...written };
    } finally {
        spies.forEach(spy => spy.mockRestore());
    }
}

test('draws the states of a file, or one of them', async () => {
    const all = await capture(file, '--svg');
    expect(all.code).toBe(0);
    expect(all.stdout.match(/data-state=/g)).toHaveLength(4);
    expect(all.stdout).not.toContain('/borrows');

    const one = await capture(file, '--svg', '--state', 'Monday', '--computed');
    expect(one.stdout.match(/data-state=/g)).toHaveLength(1);
    expect(one.stdout).toContain('/borrows');
});

test('says when there is no such state, or no states at all', async () => {
    expect(await capture(file, '--state', 'Sunday')).toMatchObject({
        code: 2, stdout: '', stderr: expect.stringContaining('no state Sunday')
    });
    expect((await capture(resolve(file, '../shop.tonto'), '--computed')).code).toBe(2);
    expect((await capture(file, '--taxonomy-only')).code).toBe(2);
});
