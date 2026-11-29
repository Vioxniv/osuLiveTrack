import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.html',
  '.css',
  '.svg',
  '.txt',
  '.editorconfig',
  '.gitignore',
]);

function isTextFile(filePath) {
  const base = path.basename(filePath);
  if (base === 'LICENSE' || base === '.editorconfig' || base === '.gitignore') {
    return true;
  }
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function listCandidateFiles() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const files = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (files.length === 0) {
    throw new Error('git ls-files returned 0 candidate files');
  }
  return files;
}

function buildRules() {
  // Encoded patterns prevent storing sensitive literals directly in the scanner.
  const b = (hex) => Buffer.from(hex, 'hex').toString('utf8');
  const blockedNames = [
    b('7669646f786c6162732e646576'),
    b('676c616666'),
    b('676176696e'),
    b('6c61666665727479'),
    b('76696f746963'),
    b('6e6f637475726e65'),
    b('767778797a'),
    b('7769737465726961'),
    b('78796c6961'),
    b('796172726f77'),
    b('7a696e6e6961'),
  ];

  return [
    {
      name: 'GitHub token',
      regex: /\b(?:gho|ghp|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/g,
    },
    {
      name: 'Hardcoded OSU_CLIENT_SECRET',
      regex:
        /OSU_CLIENT_SECRET\s*[:=]\s*["']?(?!YOUR_|PLACEHOLDER|test-secret-not-real|<|process\.env)[A-Za-z0-9._-]{16,}["']?/g,
    },
    {
      name: 'Hardcoded clientSecret value',
      regex:
        /"clientSecret"\s*:\s*"(?!YOUR_OAUTH_CLIENT_SECRET|YOUR_|PLACEHOLDER|test-secret-not-real|<)[A-Za-z0-9._-]{12,}"/g,
    },
    {
      name: 'Bearer token literal',
      regex: /\bBearer\s+(?!YOUR_ACCESS_TOKEN|<)[A-Za-z0-9._-]{24,}\b/g,
    },
    {
      name: 'Absolute user home path',
      regex:
        /(?:^|[\s"'`=:(])(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)/g,
    },
    {
      name: 'Private LAN IP address',
      regex:
        /(?:^|[^0-9.])(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?![0-9.])/g,
    },
    {
      name: 'Blocked personal or internal identifier',
      regex: new RegExp(`\\b(?:${blockedNames.join('|')})\\b`, 'gi'),
    },
  ];
}

const rules = buildRules();
const files = listCandidateFiles();
const findings = [];

for (const relPath of files) {
  if (!isTextFile(relPath)) continue;
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) continue;

  const content = fs.readFileSync(fullPath, 'utf8');
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      if (rule.regex.test(line)) {
        findings.push({ file: relPath, line: i + 1, rule: rule.name });
      }
    }
  }
}

if (findings.length > 0) {
  console.error(`Leak scan failed with ${findings.length} finding(s):`);
  for (const f of findings) {
    console.error(`- ${f.file}:${f.line} [${f.rule}]`);
  }
  process.exit(1);
}

console.log(`Leak scan clean across ${files.length} file(s).`);
