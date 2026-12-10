/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeJestA11yShards, mergeLcovShards } from './merge-jest-artifacts.mjs';

describe('merge-jest-artifacts.mjs', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-jest-artifacts-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('merges sharded jest-a11y-violations.json arrays in deterministic order', () => {
    const shardsDir = path.join(tempDir, 'a11y-shards');
    fs.mkdirSync(path.join(shardsDir, 'jest-a11y-violations-unit-1'), { recursive: true });
    fs.mkdirSync(path.join(shardsDir, 'jest-a11y-violations-unit-2'), { recursive: true });
    fs.mkdirSync(path.join(shardsDir, 'jest-a11y-violations-db'), { recursive: true });

    fs.writeFileSync(
      path.join(shardsDir, 'jest-a11y-violations-db', 'jest-a11y-violations.json'),
      JSON.stringify([{ id: 'db-rule', description: 'db issue', impact: 'moderate' }])
    );
    fs.writeFileSync(
      path.join(shardsDir, 'jest-a11y-violations-unit-1', 'jest-a11y-violations.json'),
      JSON.stringify([])
    );
    fs.writeFileSync(
      path.join(shardsDir, 'jest-a11y-violations-unit-2', 'jest-a11y-violations.json'),
      JSON.stringify([{ id: 'color-contrast', description: 'contrast', impact: 'serious' }])
    );

    const outFile = path.join(tempDir, 'test-results', 'jest-a11y-violations.json');
    const result = mergeJestA11yShards({
      inputDir: shardsDir,
      outputFile: outFile,
      expectedShards: 3,
    });

    expect(result.ok).toBe(true);
    expect(result.shardCount).toBe(3);
    expect(result.mergedCount).toBe(2);
    const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Array<{ id: string }>;
    expect(parsed.map((v) => v.id)).toEqual(['db-rule', 'color-contrast']);
  });

  it('fails closed when fewer than expected a11y shards are present', () => {
    const shardsDir = path.join(tempDir, 'a11y-shards');
    fs.mkdirSync(path.join(shardsDir, 'shard-1'), { recursive: true });
    fs.writeFileSync(path.join(shardsDir, 'shard-1', 'jest-a11y-violations.json'), '[]\n');

    const outFile = path.join(tempDir, 'test-results', 'jest-a11y-violations.json');
    const result = mergeJestA11yShards({
      inputDir: shardsDir,
      outputFile: outFile,
      expectedShards: 4,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Expected at least 4');
    expect(fs.existsSync(outFile)).toBe(false);
  });

  it('merges LCOV shards across overlapping source files and enforces line and branch thresholds', () => {
    const covDir = path.join(tempDir, 'cov-shards');
    fs.mkdirSync(path.join(covDir, 'shard-1'), { recursive: true });
    fs.mkdirSync(path.join(covDir, 'shard-2'), { recursive: true });

    fs.writeFileSync(
      path.join(covDir, 'shard-1', 'lcov.info'),
      [
        'TN:',
        'SF:src/example.ts',
        'FN:1,exampleFn',
        'FNDA:1,exampleFn',
        'FNF:1',
        'FNH:1',
        'DA:1,1',
        'DA:2,1',
        'DA:3,0',
        'DA:4,0',
        'LF:4',
        'LH:2',
        'BRDA:2,0,0,1',
        'BRDA:2,0,1,0',
        'BRF:2',
        'BRH:1',
        'end_of_record',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(covDir, 'shard-2', 'lcov.info'),
      [
        'TN:',
        'SF:src/example.ts',
        'FN:1,exampleFn',
        'FNDA:2,exampleFn',
        'FNF:1',
        'FNH:1',
        'DA:1,1',
        'DA:2,0',
        'DA:3,1',
        'DA:4,1',
        'LF:4',
        'LH:3',
        'BRDA:2,0,0,0',
        'BRDA:2,0,1,1',
        'BRF:2',
        'BRH:1',
        'end_of_record',
        '',
      ].join('\n')
    );

    const outFile = path.join(tempDir, 'coverage', 'lcov.info');
    const passRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 2,
      minLines: 80,
      minBranches: 68,
    });

    expect(passRes.ok).toBe(true);
    expect(passRes.linesHit).toBe(4);
    expect(passRes.linesFound).toBe(4);
    expect(passRes.linePct).toBe(100);
    expect(passRes.branchesHit).toBe(2);
    expect(passRes.branchesFound).toBe(2);
    expect(passRes.branchPct).toBe(100);

    const mergedLcov = fs.readFileSync(outFile, 'utf8');
    expect(mergedLcov).toContain('FNDA:3,exampleFn');
    expect(mergedLcov).toContain('DA:1,2');
    expect(mergedLcov).toContain('BRDA:2,0,1,1');

    // Verify threshold failure
    const failRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 3,
      minLines: 80,
      minBranches: 68,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain('Expected at least 3');
  });
});
