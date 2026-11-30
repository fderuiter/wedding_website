import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function checkGitRepo() {
  try {
    const gitDir = path.join(__dirname, '../.git');
    if (fs.existsSync(gitDir)) {
      return true;
    }
    const isInside = execSync('git rev-parse --is-inside-work-tree', { stdio: 'pipe' }).toString().trim();
    return isInside === 'true';
  } catch {
    return false;
  }
}

function isCiEnvValue(raw) {
  if (typeof raw !== 'string') return false;
  return ['1', 'true'].includes(raw.trim().toLowerCase());
}

function isCiEnv() {
  return isCiEnvValue(process.env.CI) || isCiEnvValue(process.env.CONTINUOUS_INTEGRATION);
}

if (isCiEnv() || !checkGitRepo()) {
  console.log('CI environment or not inside a Git repository. Skipping Git hooks configuration.');
  process.exit(0);
}

try {
  console.log('Configuring local Git hooks path...');
  execSync('git config core.hooksPath .githooks', { stdio: 'inherit' });
  console.log('Successfully configured Git hooks path to .githooks');

  // Set executable permissions on .githooks/pre-commit and .githooks/pre-push natively
  for (const hookName of ['pre-commit', 'pre-push']) {
    const hookPath = path.join(__dirname, `../.githooks/${hookName}`);
    if (fs.existsSync(hookPath)) {
      fs.chmodSync(hookPath, 0o755);
      console.log(`Successfully set executable permissions on .githooks/${hookName}`);
    } else {
      console.warn(`Warning: .githooks/${hookName} not found.`);
    }
  }
} catch (err) {
  console.error(
    'Error: Failed to configure Git hooks:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
}
