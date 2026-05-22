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
const organizerRoot = path.resolve(organizerDir);

function backupFile(filePath, timestamp) {
  const backupPath = `${filePath}.bak-${timestamp}`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function normalizeOrdering(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const ordering = {};
  for (const [key, entries] of Object.entries(value)) {
    if (!Array.isArray(entries)) continue;
    ordering[key] = entries.filter((entry) => typeof entry === 'string');
  }
  return ordering;
}

function normalizeRecents(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => typeof entry === 'string');
}

function readJsonFile(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function mergeOrderingIntoAppState(vaultDir, timestamp) {
  const orderPath = path.join(vaultDir, '.order.json');
  if (!fs.existsSync(orderPath)) return null;

  const appStatePath = path.join(vaultDir, '.app-state.json');
  const legacyOrdering = normalizeOrdering(readJsonFile(orderPath, {}));
  const existingState = readJsonFile(appStatePath, {});
  const existingOrdering = normalizeOrdering(existingState.ordering);
  const mergedState = {
    ...existingState,
    recents: normalizeRecents(existingState.recents),
    ordering: {
      ...legacyOrdering,
      ...existingOrdering,
    },
  };

  const orderBackupPath = backupFile(orderPath, timestamp);
  const appStateBackupPath = fs.existsSync(appStatePath) ? backupFile(appStatePath, timestamp) : null;

  fs.writeFileSync(appStatePath, JSON.stringify(mergedState, null, 2), 'utf-8');
  fs.unlinkSync(orderPath);

  return {
    appStatePath,
    orderPath,
    orderBackupPath,
    appStateBackupPath,
    orderingKeys: Object.keys(legacyOrdering).length,
  };
}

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

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
let usersBackupPath = null;

if (convertedFromObject || stamped > 0) {
  usersBackupPath = backupFile(usersJsonPath, timestamp);
  fs.writeFileSync(usersJsonPath, JSON.stringify(migrated, null, 2), 'utf-8');
}

const appStateMigrations = [];
const missingVaults = [];
for (const entry of migrated) {
  if (!entry || typeof entry !== 'object' || typeof entry.folderName !== 'string' || entry.folderName === '') {
    continue;
  }

  const vaultDir = path.resolve(organizerRoot, entry.folderName);
  if (!vaultDir.startsWith(organizerRoot + path.sep) && vaultDir !== organizerRoot) {
    console.warn(`Skipping invalid folderName outside ORGANIZER_DIR: ${entry.folderName}`);
    continue;
  }
  if (!fs.existsSync(vaultDir) || !fs.statSync(vaultDir).isDirectory()) {
    missingVaults.push(vaultDir);
    continue;
  }

  try {
    const migratedState = mergeOrderingIntoAppState(vaultDir, timestamp);
    if (migratedState) appStateMigrations.push(migratedState);
  } catch (err) {
    console.error(`Failed to merge ordering for ${vaultDir}:`, err.message);
    process.exit(1);
  }
}

if (convertedFromObject) {
  console.log(`Migrated ${migrated.length} user(s) to array form.`);
}
if (stamped > 0) {
  console.log(`Stamped approval='approved' on ${stamped} entry/entries missing the field.`);
}
if (usersBackupPath) {
  console.log(`Users backup written to: ${usersBackupPath}`);
  console.log(`Updated: ${usersJsonPath}`);
}
if (appStateMigrations.length > 0) {
  for (const item of appStateMigrations) {
    console.log(
      `Merged ${item.orderingKeys} ordering key(s) into ${item.appStatePath}; removed ${item.orderPath}.`
    );
    console.log(`Ordering backup written to: ${item.orderBackupPath}`);
    if (item.appStateBackupPath) {
      console.log(`Previous app-state backup written to: ${item.appStateBackupPath}`);
    }
  }
}
if (missingVaults.length > 0) {
  for (const vaultDir of missingVaults) {
    console.warn(`Skipping missing vault folder: ${vaultDir}`);
  }
}
if (!convertedFromObject && stamped === 0 && appStateMigrations.length === 0) {
  console.log('.users.json is already migrated and no legacy .order.json files were found. Nothing to do.');
}
