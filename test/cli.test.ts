import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'bun';
import { join } from 'path';

const CLI = join(import.meta.dir, '../src/cli.ts');

describe('CLI', () => {
  it('--version prints version string', () => {
    const result = spawnSync(['bun', 'run', CLI, '--version']);
    const out = result.stdout.toString().trim();
    expect(out).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('--help prints usage', () => {
    const result = spawnSync(['bun', 'run', CLI, '--help']);
    const out = result.stdout.toString();
    expect(out).toContain('gbrain-import');
    expect(out).toContain('--input');
    expect(out).toContain('--adapter');
    expect(out).toContain('--api');
  });

  it('no args prints help', () => {
    const result = spawnSync(['bun', 'run', CLI]);
    const out = result.stdout.toString();
    expect(out).toContain('--input');
  });

  it('missing --input exits with error', () => {
    const result = spawnSync(['bun', 'run', CLI, '--connector', 'gmail']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString() || result.stdout.toString()).toContain('--input');
  });

  it('non-existent input path exits with error', () => {
    const result = spawnSync(['bun', 'run', CLI, '--input', '/tmp/does-not-exist-abc123']);
    expect(result.exitCode).toBe(1);
  });

  it('obsidian adapter requires --vault', () => {
    const result = spawnSync(['bun', 'run', CLI, '--input', '/tmp', '--adapter', 'obsidian']);
    expect(result.exitCode).toBe(1);
    const output = result.stderr.toString() + result.stdout.toString();
    expect(output).toContain('--vault');
  });
});
