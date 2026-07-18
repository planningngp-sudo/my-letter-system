const fs = require('fs');
const path = require('path');
const processor = require('./processor');

const CONFIG_PATH = path.join(__dirname, '.env');
const CREDENTIALS_PATH = path.join(__dirname, 'credentials.json');

function readConfig() {
  const config = {
    googleEmail: '',
    googlePrivateKey: '',
    googleSheetId: '1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE'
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

        if (key === 'GOOGLE_SERVICE_ACCOUNT_EMAIL') config.googleEmail = val;
        else if (key === 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY') config.googlePrivateKey = val.replace(/\\n/g, '\n');
        else if (key === 'GOOGLE_SHEET_ID') config.googleSheetId = val;
      }
    });
  }

  if (fs.existsSync(CREDENTIALS_PATH)) {
    try {
      const creds = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
      if (creds.client_email) config.googleEmail = creds.client_email;
      if (creds.private_key) config.googlePrivateKey = creds.private_key;
    } catch (e) {}
  }

  return config;
}

async function main() {
  const config = readConfig();
  console.log('Acquiring token...');
  const token = await processor.getGoogleAccessToken(config.googleEmail, config.googlePrivateKey, [
    'https://www.googleapis.com/auth/spreadsheets'
  ]);
  
  console.log('Fetching spreadsheet protection details...');
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.googleSheetId}?fields=sheets(properties,protectedRanges)`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });

  if (!response.ok) {
    throw new Error(`Failed: ${await response.text()}`);
  }

  const data = await response.json();
  data.sheets.forEach(sheet => {
    console.log(`\nSheet: "${sheet.properties.title}" (ID: ${sheet.properties.sheetId})`);
    if (sheet.protectedRanges && sheet.protectedRanges.length > 0) {
      console.log('  Protected Ranges:');
      sheet.protectedRanges.forEach((pr, idx) => {
        console.log(`    [${idx + 1}] Description: ${pr.description || 'No description'}`);
        console.log(`        Range: ${JSON.stringify(pr.range)}`);
        console.log(`        Warning only: ${pr.warningOnly}`);
        console.log(`        Requesting user can edit: ${pr.requestingUserCanEdit}`);
        if (pr.editors) {
          console.log(`        Editors list: ${JSON.stringify(pr.editors)}`);
        }
      });
    } else {
      console.log('  No protected ranges on this sheet.');
    }
  });
}

main().catch(console.error);
