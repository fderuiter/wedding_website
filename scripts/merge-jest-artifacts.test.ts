/**
 * @jest-environment node
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  JEST_COVERAGE_THRESHOLDS,
  toMergeLcovThresholds,
} from './jest/coverage-thresholds.mjs';
import {
  main,
  mergeJestA11yShards,
  mergeLcovShards,
  parsePathThresholdSpec,
} from './merge-jest-artifacts.mjs';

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

  it('totals FNF/FNH and enforces global minFunctions pass and fail cases', () => {
    const covDir = path.join(tempDir, 'cov-fn');
    fs.mkdirSync(path.join(covDir, 'shard-1'), { recursive: true });
    fs.mkdirSync(path.join(covDir, 'shard-2'), { recursive: true });

    fs.writeFileSync(
      path.join(covDir, 'shard-1', 'lcov.info'),
      [
        'TN:',
        'SF:src/core/auth/token.ts',
        'FN:1,signToken',
        'FN:10,verifyToken',
        'FN:20,revokeToken',
        'FN:30,unusedHelper',
        'FNDA:2,signToken',
        'FNDA:0,verifyToken',
        'FNDA:0,revokeToken',
        'FNDA:0,unusedHelper',
        'FNF:4',
        'FNH:1',
        'DA:1,2',
        'DA:10,1',
        'LF:2',
        'LH:2',
        'end_of_record',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(covDir, 'shard-2', 'lcov.info'),
      [
        'TN:',
        'SF:src/core/auth/token.ts',
        'FN:1,signToken',
        'FN:10,verifyToken',
        'FN:20,revokeToken',
        'FN:30,unusedHelper',
        'FNDA:0,signToken',
        'FNDA:3,verifyToken',
        'FNDA:1,revokeToken',
        'FNDA:0,unusedHelper',
        'FNF:4',
        'FNH:2',
        'DA:1,1',
        'DA:10,1',
        'LF:2',
        'LH:2',
        'end_of_record',
        '',
      ].join('\n')
    );

    const outFile = path.join(tempDir, 'coverage', 'lcov.info');
    const passRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 2,
      minFunctions: 75,
    });
    expect(passRes.ok).toBe(true);
    expect(passRes.functionsFound).toBe(4);
    expect(passRes.functionsHit).toBe(3);
    expect(passRes.functionPct).toBe(75);

    const failRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 2,
      minFunctions: 80,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain('Global function coverage 75.00% is below threshold 80%');
  });

  it('enforces per-path line, branch, and function thresholds for directories and files', () => {
    const covDir = path.join(tempDir, 'cov-paths');
    fs.mkdirSync(path.join(covDir, 'shard-1'), { recursive: true });

    fs.writeFileSync(
      path.join(covDir, 'shard-1', 'lcov.info'),
      [
        'TN:',
        'SF:src/core/auth/admin.ts',
        'FN:1,verifyAdmin',
        'FN:10,signAdmin',
        'FNDA:1,verifyAdmin',
        'FNDA:1,signAdmin',
        'FNF:2',
        'FNH:2',
        'DA:1,1',
        'DA:2,1',
        'DA:3,1',
        'DA:4,1',
        'LF:4',
        'LH:4',
        'BRDA:2,0,0,1',
        'BRDA:2,0,1,1',
        'BRF:2',
        'BRH:2',
        'end_of_record',
        'TN:',
        'SF:src/core/auth/guest.ts',
        'FN:1,verifyGuest',
        'FN:10,untestedGuest',
        'FNDA:1,verifyGuest',
        'FNDA:0,untestedGuest',
        'FNF:2',
        'FNH:1',
        'DA:1,1',
        'DA:2,0',
        'LF:2',
        'LH:1',
        'BRDA:2,0,0,1',
        'BRDA:2,0,1,0',
        'BRF:2',
        'BRH:1',
        'end_of_record',
        'TN:',
        'SF:src/proxy.ts',
        'FN:1,proxy',
        'FNDA:5,proxy',
        'FNF:1',
        'FNH:1',
        'DA:1,5',
        'DA:2,5',
        'LF:2',
        'LH:2',
        'BRDA:1,0,0,5',
        'BRDA:1,0,1,2',
        'BRF:2',
        'BRH:2',
        'end_of_record',
        'TN:',
        'SF:src/utils/ssrf.ts',
        'FN:1,assertSafeUrl',
        'FN:20,isPrivateIp',
        'FNDA:3,assertSafeUrl',
        'FNDA:0,isPrivateIp',
        'FNF:2',
        'FNH:1',
        'DA:1,3',
        'DA:2,3',
        'DA:3,0',
        'DA:4,0',
        'LF:4',
        'LH:2',
        'BRDA:1,0,0,1',
        'BRDA:1,0,1,0',
        'BRF:2',
        'BRH:1',
        'end_of_record',
        '',
      ].join('\n')
    );

    const outFile = path.join(tempDir, 'coverage', 'lcov.info');

    // Pass when all per-path floors are met
    const passRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 1,
      pathThresholds: [
        { pathPrefix: 'src/core/auth/', minLines: 80, minBranches: 75, minFunctions: 75 },
        { pathPrefix: 'src/proxy.ts', minLines: 95, minBranches: 95, minFunctions: 100 },
        { pathPrefix: 'src/utils/ssrf.ts', minLines: 50, minBranches: 50, minFunctions: 50 },
      ],
    });
    expect(passRes.ok).toBe(true);
    expect(passRes.pathResults).toHaveLength(3);
    expect(passRes.pathResults[0].matchedFiles).toBe(2);
    expect(passRes.pathResults[0].functionPct).toBe(75);
    expect(passRes.pathResults[1].matchedFiles).toBe(1);
    expect(passRes.pathResults[1].functionPct).toBe(100);

    // Fail when per-path floors are violated or a configured path is unmatched
    const failRes = mergeLcovShards({
      inputDir: covDir,
      outputFile: outFile,
      expectedShards: 1,
      pathThresholds: [
        { pathPrefix: 'src/core/auth/', minLines: 90, minBranches: 80, minFunctions: 90 },
        { pathPrefix: 'src/utils/ssrf.ts', minLines: 86, minBranches: 82, minFunctions: 90 },
        { pathPrefix: 'src/missing-security.ts', minLines: 80, minBranches: 80, minFunctions: 80 },
      ],
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain('Path "src/core/auth/" line coverage 83.33% is below threshold 90%');
    expect(failRes.error).toContain('Path "src/core/auth/" branch coverage 75.00% is below threshold 80%');
    expect(failRes.error).toContain('Path "src/core/auth/" function coverage 75.00% is below threshold 90%');
    expect(failRes.error).toContain('Path "src/utils/ssrf.ts" function coverage 50.00% is below threshold 90%');
    expect(failRes.error).toContain('No coverage records matched threshold path "src/missing-security.ts"');
  });

  it('parses --path-threshold specs and enforces --min-functions and --path-threshold via main()', () => {
    expect(
      parsePathThresholdSpec('src/core/auth/:lines=85,branches=78,functions=90')
    ).toEqual({
      pathPrefix: 'src/core/auth/',
      minLines: 85,
      minBranches: 78,
      minFunctions: 90,
    });
    expect(() => parsePathThresholdSpec('invalid-no-colon')).toThrow('Invalid --path-threshold spec');
    expect(() => parsePathThresholdSpec('src/proxy.ts:unknown=50')).toThrow('Unsupported metric');

    const covDir = path.join(tempDir, 'cov-cli');
    fs.mkdirSync(path.join(covDir, 'shard-1'), { recursive: true });
    fs.writeFileSync(
      path.join(covDir, 'shard-1', 'lcov.info'),
      [
        'TN:',
        'SF:src/proxy.ts',
        'FN:1,proxy',
        'FN:20,untestedHelper',
        'FNDA:1,proxy',
        'FNDA:0,untestedHelper',
        'FNF:2',
        'FNH:1',
        'DA:1,1',
        'DA:2,1',
        'LF:2',
        'LH:2',
        'BRDA:1,0,0,1',
        'BRDA:1,0,1,1',
        'BRF:2',
        'BRH:2',
        'end_of_record',
        '',
      ].join('\n')
    );

    const outFile = path.join(tempDir, 'coverage', 'cli-lcov.info');
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      main([
        '--coverage-dir',
        covDir,
        '--coverage-out',
        outFile,
        '--expected-shards',
        '1',
        '--min-lines',
        '80',
        '--min-branches',
        '68',
        '--min-functions',
        '50',
        '--path-threshold',
        'src/proxy.ts:lines=90,branches=90,functions=50',
      ]);
      expect(exitSpy).not.toHaveBeenCalled();

      main([
        '--coverage-dir',
        covDir,
        '--coverage-out',
        outFile,
        '--expected-shards',
        '1',
        '--min-functions',
        '80',
        '--path-threshold',
        'src/proxy.ts:lines=90,branches=90,functions=95',
      ]);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('Path "src/proxy.ts" function coverage 50.00% is below threshold 95%')
      );
    } finally {
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('rejects malformed --expected-shards, --min-*, and --path-threshold CLI flags with exit code 1', () => {
    expect(() => parsePathThresholdSpec('src/proxy.ts:lines=90%')).toThrow(
      'Invalid threshold value for "lines"'
    );

    const invalidInvocations: string[][] = [
      ['--expected-shards'],
      ['--expected-shards', '--min-lines', '80'],
      ['--expected-shards', ''],
      ['--expected-shards', 'abc'],
      ['--expected-shards', '4abc'],
      ['--expected-shards', '-1'],
      ['--expected-shards', '2.5'],
      ['--min-lines'],
      ['--min-lines', ''],
      ['--min-lines', 'nan'],
      ['--min-lines', '80%'],
      ['--min-lines', '-5'],
      ['--min-lines', '101'],
      ['--min-branches'],
      ['--min-branches', '68px'],
      ['--min-branches', '100.1'],
      ['--min-functions'],
      ['--min-functions', 'NaN'],
      ['--min-functions', '-0.1'],
      ['--min-functions', '150'],
      ['--path-threshold'],
      ['--path-threshold', 'src/proxy.ts:lines=92abc'],
    ];

    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      for (const args of invalidInvocations) {
        exitSpy.mockClear();
        errSpy.mockClear();
        main(args);
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(errSpy).toHaveBeenCalledTimes(1);
      }
    } finally {
      exitSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('fails closed on empty LCOV shards and reports 0% when found counts are zero', () => {
    const emptyCovDir = path.join(tempDir, 'cov-empty');
    fs.mkdirSync(path.join(emptyCovDir, 'shard-1'), { recursive: true });
    fs.writeFileSync(path.join(emptyCovDir, 'shard-1', 'lcov.info'), '\n   \n');

    const outFile = path.join(tempDir, 'coverage', 'empty-lcov.info');

    const emptyWithExpectedShards = mergeLcovShards({
      inputDir: emptyCovDir,
      outputFile: outFile,
      expectedShards: 1,
    });
    expect(emptyWithExpectedShards.ok).toBe(false);
    expect(emptyWithExpectedShards.linePct).toBe(0);
    expect(emptyWithExpectedShards.branchPct).toBe(0);
    expect(emptyWithExpectedShards.functionPct).toBe(0);
    expect(emptyWithExpectedShards.error).toContain(
      'Merged coverage shards contain no source file (SF:) records.'
    );

    const emptyWithActiveThreshold = mergeLcovShards({
      inputDir: emptyCovDir,
      outputFile: outFile,
      expectedShards: 0,
      minLines: 80,
    });
    expect(emptyWithActiveThreshold.ok).toBe(false);
    expect(emptyWithActiveThreshold.linePct).toBe(0);
    expect(emptyWithActiveThreshold.error).toContain(
      'Merged coverage shards contain no source file (SF:) records.'
    );
    expect(emptyWithActiveThreshold.error).toContain(
      'Global line coverage 0.00% is below threshold 80%'
    );

    // Valid LCOV with zero branches passes when minBranches is 0, but fails when minBranches > 0
    const noBranchesDir = path.join(tempDir, 'cov-no-branches');
    fs.mkdirSync(path.join(noBranchesDir, 'shard-1'), { recursive: true });
    fs.writeFileSync(
      path.join(noBranchesDir, 'shard-1', 'lcov.info'),
      ['TN:', 'SF:src/simple.ts', 'FN:1,noop', 'FNDA:1,noop', 'FNF:1', 'FNH:1', 'DA:1,1', 'LF:1', 'LH:1', 'end_of_record', ''].join('\n')
    );

    const passZeroBranches = mergeLcovShards({
      inputDir: noBranchesDir,
      outputFile: outFile,
      expectedShards: 1,
      minLines: 80,
      minBranches: 0,
      minFunctions: 80,
    });
    expect(passZeroBranches.ok).toBe(true);
    expect(passZeroBranches.branchPct).toBe(0);

    const failZeroBranches = mergeLcovShards({
      inputDir: noBranchesDir,
      outputFile: outFile,
      expectedShards: 1,
      minLines: 80,
      minBranches: 10,
      minFunctions: 80,
    });
    expect(failZeroBranches.ok).toBe(false);
    expect(failZeroBranches.branchPct).toBe(0);
    expect(failZeroBranches.error).toContain('Global branch coverage 0.00% is below threshold 10%');
  });

  it('enforces shared JEST_COVERAGE_THRESHOLDS via --use-jest-thresholds and supports explicit overrides', () => {
    const buildFullLcov = (ssrfFunctionsHit: number) =>
      [
        'TN:',
        'SF:src/core/auth/session.ts',
        'FN:1,verify',
        'FNDA:1,verify',
        'FNF:1',
        'FNH:1',
        'DA:1,1',
        'LF:1',
        'LH:1',
        'BRDA:1,0,0,1',
        'BRF:1',
        'BRH:1',
        'end_of_record',
        'TN:',
        'SF:src/proxy.ts',
        'FN:1,proxy',
        'FNDA:1,proxy',
        'FNF:1',
        'FNH:1',
        'DA:1,1',
        'LF:1',
        'LH:1',
        'BRDA:1,0,0,1',
        'BRF:1',
        'BRH:1',
        'end_of_record',
        'TN:',
        'SF:src/utils/ssrf.ts',
        'FN:1,assertSafeUrl',
        'FN:2,isPrivateIp',
        `FNDA:${ssrfFunctionsHit > 0 ? 1 : 0},assertSafeUrl`,
        `FNDA:${ssrfFunctionsHit > 1 ? 1 : 0},isPrivateIp`,
        'FNF:2',
        `FNH:${ssrfFunctionsHit}`,
        'DA:1,1',
        'LF:1',
        'LH:1',
        'BRDA:1,0,0,1',
        'BRF:1',
        'BRH:1',
        'end_of_record',
        '',
      ].join('\n');

    const covDir = path.join(tempDir, 'cov-shared');
    fs.mkdirSync(path.join(covDir, 'shard-1'), { recursive: true });
    const lcovPath = path.join(covDir, 'shard-1', 'lcov.info');
    const outFile = path.join(tempDir, 'coverage', 'shared-lcov.info');

    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      // Passes when all shared global and security-path floors are satisfied
      fs.writeFileSync(lcovPath, buildFullLcov(2));
      main([
        '--coverage-dir',
        covDir,
        '--coverage-out',
        outFile,
        '--expected-shards',
        '1',
        '--use-jest-thresholds',
      ]);
      expect(exitSpy).not.toHaveBeenCalled();

      // Fails when src/utils/ssrf.ts function coverage drops to 50% (below 90% floor)
      fs.writeFileSync(lcovPath, buildFullLcov(1));
      main([
        '--coverage-dir',
        covDir,
        '--coverage-out',
        outFile,
        '--expected-shards',
        '1',
        '--use-jest-thresholds',
      ]);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('Path "src/utils/ssrf.ts" function coverage 50.00% is below threshold 90%')
      );

      // Explicit overrides adjust only the specified metric/path while preserving other shared floors
      exitSpy.mockClear();
      errSpy.mockClear();
      main([
        '--coverage-dir',
        covDir,
        '--coverage-out',
        outFile,
        '--expected-shards',
        '1',
        '--use-jest-thresholds',
        '--min-functions',
        '70',
        '--path-threshold',
        'src/utils/ssrf.ts:lines=86,branches=82,functions=50',
      ]);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('keeps .github/workflows/ci.yml merge-jest step in parity with jest.config.mjs shared thresholds', () => {
    const ciWorkflowPath = path.resolve(process.cwd(), '.github/workflows/ci.yml');
    const ciWorkflow = fs.readFileSync(ciWorkflowPath, 'utf8');
    const mergeStepMatch = ciWorkflow.match(
      /- name: Merge Sharded Jest A11y and Coverage Artifacts[\s\S]*?- name: Upload Merged Test Coverage/
    );
    expect(mergeStepMatch).not.toBeNull();
    const mergeStepBlock = mergeStepMatch?.[0] ?? '';

    expect(mergeStepBlock).toContain('id: merge-jest');
    expect(mergeStepBlock).toContain('node scripts/merge-jest-artifacts.mjs');
    expect(mergeStepBlock).toContain('--expected-shards 4');
    expect(mergeStepBlock).toContain('--use-jest-thresholds');
    expect(mergeStepBlock).not.toContain('--min-lines');
    expect(mergeStepBlock).not.toContain('--min-branches');
    expect(mergeStepBlock).not.toContain('--min-functions');
    expect(mergeStepBlock).not.toContain('--path-threshold');

    // Verify jest.config.mjs exposes the exact JEST_COVERAGE_THRESHOLDS object
    const probeScript = `
      import defaultCfgPromise from './jest.config.mjs';
      const cfg = await defaultCfgPromise;
      process.stdout.write('\\n__JEST_THRESHOLD_PARITY__:' + JSON.stringify(cfg.coverageThreshold ?? null));
    `;
    const res = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', probeScript, '--', '--coverage'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, npm_lifecycle_event: 'test:cov' },
      }
    );
    expect(res.status).toBe(0);
    const jsonPart = res.stdout.split('__JEST_THRESHOLD_PARITY__:')[1] ?? 'null';
    expect(JSON.parse(jsonPart)).toEqual(JEST_COVERAGE_THRESHOLDS);

    // Verify helper maps every block cleanly
    expect(toMergeLcovThresholds(JEST_COVERAGE_THRESHOLDS)).toEqual({
      minLines: 80,
      minBranches: 68,
      minFunctions: 80,
      pathThresholds: [
        { pathPrefix: 'src/core/auth/', minLines: 85, minBranches: 78, minFunctions: 90 },
        { pathPrefix: 'src/proxy.ts', minLines: 92, minBranches: 88, minFunctions: 95 },
        { pathPrefix: 'src/utils/ssrf.ts', minLines: 86, minBranches: 82, minFunctions: 90 },
      ],
    });
  });
});
