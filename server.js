const http = require('http');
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
    googlePrivateKey: (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    googleSheetId: process.env.GOOGLE_SHEET_ID || '1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE',
    googleDriveFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID || '',
    googleAppsScriptUrl: process.env.GOOGLE_APPS_SCRIPT_URL || '',
    ourCompany: process.env.OUR_COMPANY || 'AICPL',
    port: parseInt(process.env.PORT, 10) || 3000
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

        if (key === 'OPENAI_API_KEY' && val) config.openAiApiKey = val;
        else if (key === 'GOOGLE_SERVICE_ACCOUNT_EMAIL' && val) config.googleEmail = val;
        else if (key === 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY' && val) config.googlePrivateKey = val.replace(/\\n/g, '\n');
        else if (key === 'GOOGLE_SHEET_ID' && val) config.googleSheetId = val;
        else if (key === 'GOOGLE_DRIVE_FOLDER_ID' && val) config.googleDriveFolderId = val;
        else if (key === 'GOOGLE_APPS_SCRIPT_URL' && val) config.googleAppsScriptUrl = val;
        else if (key === 'OUR_COMPANY' && val) config.ourCompany = val;
        else if (key === 'PORT' && val) config.port = parseInt(val, 10) || config.port;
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
      console.error('Error reading credentials.json:', err.message);
    }
  }

  return config;
}

/**
 * Saves config to .env file
 */
function writeConfig(config) {
  const lines = [
    `OPENAI_API_KEY=${config.openAiApiKey || ''}`,
    `GOOGLE_SERVICE_ACCOUNT_EMAIL=${config.googleEmail || ''}`,
    `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="${(config.googlePrivateKey || '').replace(/\n/g, '\\n')}"`,
    `GOOGLE_SHEET_ID=${config.googleSheetId || ''}`,
    `GOOGLE_DRIVE_FOLDER_ID=${config.googleDriveFolderId || ''}`,
    `GOOGLE_APPS_SCRIPT_URL=${config.googleAppsScriptUrl || ''}`,
    `OUR_COMPANY=${config.ourCompany || 'AICPL'}`,
    `PORT=${config.port || 3000}`
  ];
  fs.writeFileSync(CONFIG_PATH, lines.join('\n'), 'utf8');
}

/**
 * Parses multipart/form-data body
 */
function parseMultipart(buffer, boundary) {
  const parts = [];
  const boundaryBuffer = Buffer.from(`--${boundary}`);
  let start = 0;

  while (true) {
    const idx = buffer.indexOf(boundaryBuffer, start);
    if (idx === -1) break;

    const nextIdx = buffer.indexOf(boundaryBuffer, idx + boundaryBuffer.length);
    if (nextIdx === -1) break;

    // Slice part content (excluding boundary and CRLF)
    const part = buffer.slice(idx + boundaryBuffer.length + 2, nextIdx - 2);

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd !== -1) {
      const headerText = part.slice(0, headerEnd).toString('utf8');
      const body = part.slice(headerEnd + 4);

      const headers = {};
      headerText.split('\r\n').forEach(line => {
        const colonIdx = line.indexOf(':');
        if (colonIdx !== -1) {
          const key = line.slice(0, colonIdx).trim().toLowerCase();
          const val = line.slice(colonIdx + 1).trim();
          headers[key] = val;
        }
      });

      parts.push({ headers, body });
    }
    start = nextIdx;
  }
  return parts;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const config = readConfig();

  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // 1. Static UI serving
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    const htmlPath = path.join(__dirname, 'public', 'index.html');
    if (fs.existsSync(htmlPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(fs.readFileSync(htmlPath));
    } else {
      res.writeHead(404);
      res.end('UI file public/index.html not found. Please create it.');
    }
    return;
  }

  // 2. Read Configuration API
  if (req.method === 'GET' && url.pathname === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // Mask private key for security in response
    const maskedConfig = { ...config };
    if (maskedConfig.googlePrivateKey) {
      maskedConfig.googlePrivateKey = maskedConfig.googlePrivateKey.slice(0, 50) + '...[MASKED]...';
    }
    res.end(JSON.stringify(maskedConfig));
    return;
  }

  // 3. Write Configuration API
  if (req.method === 'POST' && url.pathname === '/api/config') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const newConfig = JSON.parse(body);
        
        // If key is masked in request, keep the old one
        if (newConfig.googlePrivateKey && newConfig.googlePrivateKey.includes('...[MASKED]...')) {
          newConfig.googlePrivateKey = config.googlePrivateKey;
        }

        writeConfig({ ...config, ...newConfig });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Configuration saved.' }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: err.message }));
      }
    });
    return;
  }

  // 4. Verify Credentials API
  if (req.method === 'POST' && url.pathname === '/api/verify') {
    try {
      const googleToken = await processor.getGoogleAccessToken(config.googleEmail, config.googlePrivateKey, [
        'https://www.googleapis.com/auth/spreadsheets'
      ]);
      
      // Try to read sheet metadata to verify sheet access
      const sheetVerify = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.googleSheetId}?fields=properties.title`, {
        headers: { 'Authorization': `Bearer ${googleToken}` }
      });
      
      if (!sheetVerify.ok) {
        throw new Error(`Google Sheets access failed: ${await sheetVerify.text()}`);
      }

      const sheetTitle = (await sheetVerify.json()).properties.title;

      // Verify OpenAI Key
      const openAiVerify = await fetch('https://api.openai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${config.openAiApiKey}` }
      });

      if (!openAiVerify.ok) {
        throw new Error(`OpenAI API Key verification failed: ${await openAiVerify.text()}`);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        message: `Verified successfully! Connected to Google Sheet: "${sheetTitle}" and OpenAI API.`
      }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: err.message }));
    }
    return;
  }

  // 5. Process Letter API (with stream log response)
  if (req.method === 'POST' && url.pathname === '/api/process') {
    const contentType = req.headers['content-type'];
    if (!contentType || !contentType.includes('multipart/form-data')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Invalid Content-Type' }));
      return;
    }

    const boundaryMatch = contentType.match(/boundary=([^;]+)/);
    if (!boundaryMatch) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'No multipart boundary found' }));
      return;
    }

    const boundary = boundaryMatch[1];
    const chunks = [];

    req.on('data', chunk => { chunks.push(chunk); });
    req.on('end', async () => {
      const buffer = Buffer.concat(chunks);
      
      // Start chunked streaming response
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Transfer-Encoding': 'chunked',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      });

      const writeStreamLog = (message, status = 'info', data = null) => {
        res.write(JSON.stringify({ type: 'log', message, status, data }) + '\n');
      };

      try {
        const parts = parseMultipart(buffer, boundary);
        const filePart = parts.find(p => p.headers['content-disposition'] && p.headers['content-disposition'].includes('filename='));
        
        if (!filePart) {
          writeStreamLog('Error: No file uploaded', 'error');
          res.end();
          return;
        }

        const disposition = filePart.headers['content-disposition'];
        const filenameMatch = disposition.match(/filename="([^"]+)"/);
        const filename = filenameMatch ? filenameMatch[1] : `letter_${Date.now()}`;
        
        // Write file temporarily
        const tempPath = path.join(__dirname, 'temp_' + filename);
        fs.writeFileSync(tempPath, filePart.body);

        writeStreamLog(`Uploaded temporary file to ${tempPath}`);

        try {
          const result = await processor.processLetterWorkflow(tempPath, {
            openAiApiKey: config.openAiApiKey,
            googleEmail: config.googleEmail,
            googlePrivateKey: config.googlePrivateKey,
            googleSheetId: config.googleSheetId,
            googleDriveFolderId: config.googleDriveFolderId,
            googleAppsScriptUrl: config.googleAppsScriptUrl,
            ourCompany: config.ourCompany
          }, (msg) => {
            writeStreamLog(msg, 'info');
          });

          if (result === 'Letter already exists.') {
            writeStreamLog('Letter already exists in Google Sheets. Skipping record creation.', 'warning', { duplicate: true });
          } else {
            writeStreamLog('Workflow completed successfully.', 'success', result);
          }
        } finally {
          // Cleanup temp file
          if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
          }
        }
      } catch (err) {
        writeStreamLog(`Error: ${err.message}`, 'error');
      } finally {
        res.end();
      }
    });
    return;
  }

  // Get sheet data preview
  if (req.method === 'GET' && req.url === '/api/sheet-data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    try {
      const config = readConfig();
      if (!config.googleEmail || !config.googlePrivateKey || !config.googleSheetId) {
        res.end(JSON.stringify({ success: false, error: 'Google Sheet configuration is missing.' }));
        return;
      }
      
      const token = await processor.getGoogleAccessToken(config.googleEmail, config.googlePrivateKey, [
        'https://www.googleapis.com/auth/spreadsheets'
      ]);
      
      const metadataRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.googleSheetId}?fields=sheets.properties.title`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      
      let sheetName = 'Sheet1';
      if (metadataRes.ok) {
        const metadata = await metadataRes.json();
        if (metadata.sheets && metadata.sheets.length > 0) {
          const match = metadata.sheets.find(s => s.properties.title === 'All Correspondence');
          sheetName = match ? match.properties.title : metadata.sheets[0].properties.title;
        }
      }
      
      const valuesRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.googleSheetId}/values/${encodeURIComponent(sheetName)}!A1:P150`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      
      if (!valuesRes.ok) {
        throw new Error(`Sheets API returned: ${valuesRes.statusText}`);
      }
      
      const valuesData = await valuesRes.json();
      res.end(JSON.stringify({ success: true, values: valuesData.values || [] }));
    } catch (err) {
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  const PROJECTS_JSON_PATH = path.join(__dirname, 'projects.json');

  // GET projects config
  if (req.method === 'GET' && req.url === '/api/projects') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    try {
      if (fs.existsSync(PROJECTS_JSON_PATH)) {
        res.end(fs.readFileSync(PROJECTS_JSON_PATH, 'utf8'));
      } else {
        res.end(JSON.stringify({}));
      }
    } catch (err) {
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // POST projects config
  if (req.method === 'POST' && req.url === '/api/projects') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        fs.writeFileSync(PROJECTS_JSON_PATH, JSON.stringify(parsed, null, 2), 'utf8');
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 404 fallback
  res.writeHead(404);
  res.end('Not Found');
});

// Load config and start server
const appConfig = readConfig();
const PORT = appConfig.port || 3000;
server.listen(PORT, () => {
  console.log(`Letter Management System running locally at http://localhost:${PORT}`);
});
