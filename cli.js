const fs = require('fs');
const path = require('path');
const processor = require('./processor');

const CONFIG_PATH = path.join(__dirname, '.env');
const CREDENTIALS_PATH = path.join(__dirname, 'credentials.json');

/**
 * Reads configuration from .env and credentials.json
 */
function readConfig() {
  const config = {
    openAiApiKey: process.env.OPENAI_API_KEY || '',
    googleEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '',
    googlePrivateKey: process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '',
    googleSheetId: process.env.GOOGLE_SHEET_ID || '1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE',
    googleDriveFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID || '',
    ourCompany: process.env.OUR_COMPANY || 'AICPL'
  };

  if (fs.existsSync(CONFIG_PATH)) {
    const content = fs.readFileSync(CONFIG_PATH, 'utf8');
    content.split(/\r?\n/).forEach(line => {
      const match = line.match(/^\s*([\w_]+)\s*=\s*(.*)\s*$/);
      if (match) {
        const key = match[1];
        let val = match[2].trim();
        if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
        if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);

        if (key === 'OPENAI_API_KEY') config.openAiApiKey = val;
        else if (key === 'GOOGLE_SERVICE_ACCOUNT_EMAIL') config.googleEmail = val;
        else if (key === 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY') config.googlePrivateKey = val.replace(/\\n/g, '\n');
        else if (key === 'GOOGLE_SHEET_ID') config.googleSheetId = val;
        else if (key === 'GOOGLE_DRIVE_FOLDER_ID') config.googleDriveFolderId = val;
        else if (key === 'OUR_COMPANY') config.ourCompany = val;
      }
    });
  }

  // Fallback to credentials.json for service account email/key if present
  if (fs.existsSync(CREDENTIALS_PATH)) {
    try {
      const creds = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
      if (creds.client_email) config.googleEmail = creds.client_email;
      if (creds.private_key) config.googlePrivateKey = creds.private_key;
    } catch (err) {
      console.error('[LOG] Error reading credentials.json:', err.message);
    }
  }

  return config;
}

async function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Error: Please provide a path to a letter file.');
    console.error('Usage: agy-node cli.js <path-to-file>');
    process.exit(1);
  }

  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) {
    console.error(`Error: File not found at path: ${absolutePath}`);
    process.exit(1);
  }

  const config = readConfig();

  // Validate critical keys
  if (!config.openAiApiKey) {
    console.error('Error: OPENAI_API_KEY is not set. Please configure it in your .env file.');
    process.exit(1);
  }
  if (!config.googleEmail || !config.googlePrivateKey) {
    console.error('Error: Google Service Account credentials are not set.');
    console.exit(1);
  }

  try {
    // Run the processor workflow, redirecting logs to stderr to keep stdout clean for JSON
    const result = await processor.processLetterWorkflow(absolutePath, config, (logMsg) => {
      console.error(`[LOG] ${logMsg}`);
    });

    if (result === 'Letter already exists.') {
      console.log('Letter already exists.');
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(`[LOG] Process failed: ${err.message}`);
    console.exit(1);
  }
}

main().catch(err => {
  console.error('Unhandled CLI Error:', err);
  process.exit(1);
});
