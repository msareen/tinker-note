const fs = require('fs');
const path = require('path');
const readline = require('readline');

// Load environment variables from .env.local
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

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const ask = (query) => new Promise((resolve) => rl.question(query, resolve));

async function main() {
  const organizerDir = process.env.ORGANIZER_DIR;
  if (!organizerDir) {
    console.error('Error: ORGANIZER_DIR environment variable is not set in .env.local');
    process.exit(1);
  }

  const usersJsonPath = path.join(path.resolve(organizerDir), '.users.json');
  let users = [];

  if (fs.existsSync(usersJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(usersJsonPath, 'utf-8'));
      if (Array.isArray(parsed)) {
        users = parsed;
        console.log(`Existing .users.json found at ${usersJsonPath}`);
      } else {
        console.error('Existing .users.json is in the legacy object format. Run `bun run migrate-user-schema` first.');
        process.exit(1);
      }
    } catch (e) {
      console.error('Error parsing existing .users.json, starting fresh.');
    }
  } else {
    console.log(`No .users.json found. Creating new at ${usersJsonPath}`);
  }

  console.log('\n--- Add New User ---');
  const telegramId = (await ask('Telegram ID (optional, press enter to skip): ')).trim();
  const email = (await ask('Google Email: ')).trim().toLowerCase();
  const folderName = await ask('Folder Name (subdirectory in ORGANIZER_DIR): ');
  const displayName = await ask('Display Name: ');

  const newEntry = {
    ...(telegramId ? { telegramId } : {}),
    folderName,
    displayName,
    telegramFirstName: displayName,
    email,
    registeredAt: new Date().toISOString(),
    approval: 'approved',
  };

  const dupIndex = users.findIndex((u) => u.email?.toLowerCase() === email);
  if (dupIndex >= 0) {
    console.log(`Note: existing entry for email ${email} will be overwritten.`);
    users[dupIndex] = newEntry;
  } else {
    users.push(newEntry);
  }

  try {
    // Ensure directory exists
    const dir = path.dirname(usersJsonPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(usersJsonPath, JSON.stringify(users, null, 2));
    console.log(`\nSuccessfully updated .users.json`);
    
    // Suggest next step
    const userFolderPath = path.join(path.resolve(organizerDir), folderName);
    if (!fs.existsSync(userFolderPath)) {
      console.log(`\nNote: User folder ${userFolderPath} does not exist yet.`);
      const createDir = await ask(`Create it now? (y/n): `);
      if (createDir.toLowerCase() === 'y') {
        fs.mkdirSync(userFolderPath, { recursive: true });
        console.log(`Created directory: ${userFolderPath}`);
      }
    }
  } catch (err) {
    console.error('Error writing .users.json:', err.message);
  }

  rl.close();
}

main();
