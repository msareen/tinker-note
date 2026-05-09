const fs = require('fs');
const path = require('path');

const envPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

const organizerDir = process.env.ORGANIZER_DIR;
if (!organizerDir) {
  console.error('Error: ORGANIZER_DIR environment variable is not set in .env.local');
  process.exit(1);
}

const usersJsonPath = path.join(path.resolve(organizerDir), '.users.json');

if (!fs.existsSync(usersJsonPath)) {
  console.log(`No .users.json found at ${usersJsonPath}. Nothing to migrate.`);
  process.exit(0);
}

let parsed;
try {
  parsed = JSON.parse(fs.readFileSync(usersJsonPath, 'utf-8'));
} catch (err) {
  console.error(`Failed to parse ${usersJsonPath}:`, err.message);
  process.exit(1);
}

let array;
let convertedFromObject = false;

if (Array.isArray(parsed)) {
  array = parsed;
} else if (parsed !== null && typeof parsed === 'object') {
  convertedFromObject = true;
  array = Object.entries(parsed).map(([telegramId, entry]) => {
    if (entry === null || typeof entry !== 'object') {
      throw new Error(`Entry for key ${telegramId} is not an object`);
    }
    return { telegramId, ...entry };
  });
} else {
  console.error('.users.json is neither an array nor an object — refusing to overwrite.');
  process.exit(1);
}

let stamped = 0;
const migrated = array.map((entry) => {
  if (entry && typeof entry === 'object' && !entry.approval) {
    stamped++;
    return { ...entry, approval: 'approved' };
  }
  return entry;
});

if (!convertedFromObject && stamped === 0) {
  console.log('.users.json is already in array form and every entry has approval. Nothing to do.');
  process.exit(0);
}

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = `${usersJsonPath}.bak-${timestamp}`;
fs.copyFileSync(usersJsonPath, backupPath);

fs.writeFileSync(usersJsonPath, JSON.stringify(migrated, null, 2), 'utf-8');

if (convertedFromObject) {
  console.log(`Migrated ${migrated.length} user(s) to array form.`);
}
if (stamped > 0) {
  console.log(`Stamped approval='approved' on ${stamped} entry/entries missing the field.`);
}
console.log(`Backup written to: ${backupPath}`);
console.log(`Updated: ${usersJsonPath}`);
