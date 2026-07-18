const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

// Polyfill DOMMatrix for pdf-parse
global.DOMMatrix = class DOMMatrix {};
const pdf = require('pdf-parse');

const PROJECTS_JSON_PATH = path.join(__dirname, 'projects.json');

function readProjectsConfig() {
  if (fs.existsSync(PROJECTS_JSON_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(PROJECTS_JSON_PATH, 'utf8'));
    } catch (e) {
      console.error('Failed to parse projects.json:', e.message);
    }
  }
  return {};
}

/**
 * Helper to extract folder ID from Google Drive URL if a full URL is provided
 */
function extractFolderId(input) {
  if (!input) return '';
  const trimmed = input.trim();
  if (trimmed.startsWith('http')) {
    const match = trimmed.match(/\/folders\/([a-zA-Z0-9-_]+)/) || trimmed.match(/\/open\?id=([a-zA-Z0-9-_]+)/);
    return match ? match[1] : trimmed;
  }
  return trimmed;
}

/**
 * Resolves the first sheet tab name dynamically, defaulting to "All Correspondence" if available.
 */
async function getFirstSheetName(spreadsheetId, accessToken) {
  try {
    const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties.title`, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    if (response.ok) {
      const data = await response.json();
      if (data.sheets && data.sheets.length > 0) {
        const match = data.sheets.find(s => s.properties.title === 'All Correspondence');
        return match ? match.properties.title : data.sheets[0].properties.title;
      }
    }
  } catch (e) {
    console.error('Failed to get sheet name:', e.message);
  }
  return 'Sheet1';
}

/**
 * Formats a date string to M/D/YYYY (e.g. 7/9/2026 for 9th July 2026), stripping leading zeros.
 */
function formatToMDYYYY(dateStr) {
  if (!dateStr) return '';
  const clean = dateStr.trim();
  const parts = clean.split(/[-/.]/);
  if (parts.length === 3) {
    let p0 = parseInt(parts[0], 10);
    let p1 = parseInt(parts[1], 10);
    let p2 = parseInt(parts[2], 10);
    if (isNaN(p0) || isNaN(p1) || isNaN(p2)) return clean;
    
    // Normalize year
    if (p2 < 100) p2 = 2000 + p2;
    if (p0 > 1000) {
      // YYYY-MM-DD
      return `${p1}/${p2}/${p0}`;
    }
    
    // Check if it's already M/D/YYYY (e.g. 7/17/2026) where p1 > 12
    if (p1 > 12) {
      return `${p0}/${p1}/${p2}`;
    }
    // Check if it's D-M-YYYY (e.g. 17-7-2026) where p0 > 12
    if (p0 > 12) {
      return `${p1}/${p0}/${p2}`;
    }
    // Ambiguous, e.g. 7/9/2026. Assume p0 is month and p1 is day.
    return `${p0}/${p1}/${p2}`;
  }
  return clean;
}

/**
 * Extracts text from a DOCX file using native Windows PowerShell
 */
function extractDocxText(docxPath) {
  if (!fs.existsSync(docxPath)) {
    throw new Error(`DOCX file not found: ${docxPath}`);
  }
  const absolutePath = path.resolve(docxPath);
  const tempDir = path.join(path.dirname(absolutePath), `temp_docx_${Date.now()}`);
  const escapedDocxPath = absolutePath.replace(/'/g, "''");
  const escapedTempDir = tempDir.replace(/'/g, "''");

  const psScript = `
    $ErrorActionPreference = 'Stop'
    $tempZip = Join-Path (Split-Path '${escapedDocxPath}') ('temp_' + (Split-Path '${escapedDocxPath}' -Leaf) + '.zip')
    Copy-Item -Path '${escapedDocxPath}' -Destination $tempZip -Force
    [void][System.IO.Directory]::CreateDirectory('${escapedTempDir}')
    Expand-Archive -Path $tempZip -DestinationPath '${escapedTempDir}' -Force
    Remove-Item -Path $tempZip -Force
    if (Test-Path '${escapedTempDir}\\word\\document.xml') {
      [xml]$xml = Get-Content '${escapedTempDir}\\word\\document.xml' -Encoding UTF8
      $ns = New-Object Xml.XmlNamespaceManager($xml.NameTable)
      $ns.AddNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main')
      $textNodes = $xml.SelectNodes('//w:t', $ns)
      $text = ($textNodes | ForEach-Object { $_.InnerText }) -join ' '
      Write-Output $text
    }
    Remove-Item -Path '${escapedTempDir}' -Recurse -Force
  `;

  const scriptPath = path.join(path.dirname(absolutePath), `extract_${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, psScript, 'utf8');

  try {
    const result = cp.execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`, { encoding: 'utf8' });
    return result.trim();
  } catch (err) {
    if (fs.existsSync(tempDir)) {
      try {
        cp.execSync(`powershell -NoProfile -Command "Remove-Item -Path '${escapedTempDir.replace(/'/g, "''")}' -Recurse -Force"`);
      } catch (cleanupErr) {}
    }
    throw new Error(`Failed to extract DOCX text: ${err.message}`);
  } finally {
    if (fs.existsSync(scriptPath)) {
      fs.unlinkSync(scriptPath);
    }
  }
}

async function extractPdfText(fileBuffer) {
  try {
    const uint8Array = new Uint8Array(fileBuffer);
    const parser = new pdf.PDFParse(uint8Array);
    // Parse only the first 2 pages for text to avoid processing attachments
    const data = await parser.getText({ partial: [1, 2] });
    if (data && data.pages && data.pages.length > 0) {
      return data.pages.map(page => page.text || '').join('\n\n').trim();
    }
    return data.text ? data.text.trim() : '';
  } catch (err) {
    throw new Error(`Failed to parse digital PDF: ${err.message}`);
  }
}

/**
 * Renders each page of the PDF to a PNG image buffer using local Skia Canvas
 */
async function renderPdfPagesToImages(fileBuffer) {
  const uint8Array = new Uint8Array(fileBuffer);
  const parser = new pdf.PDFParse(uint8Array);
  // Render only the first 2 pages to avoid rendering attachments
  const result = await parser.getScreenshot({ imageBuffer: true, scale: 1.5, partial: [1, 2] });
  
  const images = [];
  if (result && result.pages) {
    for (const page of result.pages) {
      if (page.data && page.data.length > 0) {
        images.push({
          buffer: Buffer.from(page.data),
          mimeType: 'image/png'
        });
      }
    }
  }
  return images;
}

/**
 * Signs a JWT for Google OAuth2 using pure Node.js crypto
 */
function signGoogleJWT(email, privateKey, scopes) {
  const header = { alg: 'RS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: email,
    scope: scopes.join(' '),
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now
  };

  const base64UrlHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const base64UrlPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${base64UrlHeader}.${base64UrlPayload}`);
  
  // Format private key properly in case newlines were escaped
  const formattedKey = privateKey.replace(/\\n/g, '\n');
  const signature = sign.sign(formattedKey, 'base64url');

  return `${base64UrlHeader}.${base64UrlPayload}.${signature}`;
}

/**
 * Exchanges Google JWT for an OAuth2 access token
 */
async function getGoogleAccessToken(email, privateKey, scopes) {
  const jwt = signGoogleJWT(email, privateKey, scopes);
  
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });

  const data = await response.json();
  if (data.error) {
    throw new Error(`Google Auth failed: ${data.error_description || data.error}`);
  }
  return data.access_token;
}

/**
 * Uploads a file via Google Apps Script Web App to bypass Service Account storage quotas
 */
async function uploadFileViaAppsScript(fileName, fileBuffer, mimeType, folderId, appsScriptUrl) {
  const cleanFolderId = extractFolderId(folderId);
  const fileBase64 = fileBuffer.toString('base64');
  
  const response = await fetch(appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      folderId: cleanFolderId,
      fileName: fileName,
      fileBase64: fileBase64,
      mimeType: mimeType
    })
  });
  
  if (!response.ok) {
    throw new Error(`Apps Script upload failed: ${response.statusText}`);
  }
  
  const data = await response.json();
  if (!data.success) {
    throw new Error(`Apps Script upload failed: ${data.error}`);
  }
  return data.url;
}

/**
 * Uploads a file to Google Drive and makes it viewable by anyone with the link
 */
async function uploadFileToDrive(fileName, fileBuffer, mimeType, accessToken, folderId, appsScriptUrl) {
  if (appsScriptUrl) {
    return await uploadFileViaAppsScript(fileName, fileBuffer, mimeType, folderId, appsScriptUrl);
  }

  // 1. Multipart upload
  const cleanFolderId = extractFolderId(folderId);
  const boundary = 'letter_system_boundary_' + Date.now();
  const metadata = {
    name: fileName,
    parents: cleanFolderId ? [cleanFolderId] : []
  };

  const header = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
  const fileHeader = `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const footer = `\r\n--${boundary}--`;

  const multipartBody = Buffer.concat([
    Buffer.from(header, 'utf8'),
    Buffer.from(fileHeader, 'utf8'),
    fileBuffer,
    Buffer.from(footer, 'utf8')
  ]);

  const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: multipartBody
  });

  if (!uploadRes.ok) {
    const errorText = await uploadRes.text();
    throw new Error(`Google Drive upload failed: ${errorText}`);
  }

  const fileData = await uploadRes.json();
  const fileId = fileData.id;

  // 2. Set permission to anyone reader (so URL is accessible to spreadsheet viewers)
  await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      role: 'reader',
      type: 'anyone'
    })
  });

  // 3. Get webViewLink
  const metaRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=webViewLink`, {
    headers: { 'Authorization': `Bearer ${accessToken}` }
  });
  const metaData = await metaRes.json();
  return metaData.webViewLink || `https://drive.google.com/open?id=${fileId}`;
}

/**
 * Performs OCR by uploading a scanned PDF or image to Google Drive as a Google Doc,
 * exporting the text, and deleting the temporary file.
 */
async function ocrViaGoogleDrive(fileName, fileBuffer, mimeType, accessToken, folderId) {
  console.log('Sending file to Google Drive Cloud OCR...');
  
  // 1. Upload file and request conversion to Google Doc
  const cleanFolderId = extractFolderId(folderId);
  const boundary = 'ocr_system_boundary_' + Date.now();
  const metadata = {
    name: `temp_ocr_${Date.now()}`,
    mimeType: 'application/vnd.google-apps.document', // Force Google Doc conversion (OCR)
    parents: cleanFolderId ? [cleanFolderId] : []
  };

  const header = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
  const fileHeader = `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const footer = `\r\n--${boundary}--`;

  const multipartBody = Buffer.concat([
    Buffer.from(header, 'utf8'),
    Buffer.from(fileHeader, 'utf8'),
    fileBuffer,
    Buffer.from(footer, 'utf8')
  ]);

  const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: multipartBody
  });

  if (!uploadRes.ok) {
    const errorText = await uploadRes.text();
    throw new Error(`Google Drive OCR upload failed: ${errorText}`);
  }

  const fileData = await uploadRes.json();
  const fileId = fileData.id;

  let textContent = '';
  try {
    // 2. Export Google Doc as plain text
    const exportRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=text/plain`, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    if (!exportRes.ok) {
      throw new Error(`Failed to export OCR text: ${await exportRes.text()}`);
    }
    textContent = await exportRes.text();
  } finally {
    // 3. Delete the temporary file
    await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
  }

  return textContent;
}

/**
 * Sends file contents (text or image base64) to OpenAI's gpt-4o for structural extraction.
 */
async function analyzeLetter(fileContent, fileType, mimeType, openAiApiKey, ourCompany = 'AICPL') {
  const projects = readProjectsConfig();
  const projectKeys = Object.keys(projects);
  const projectListStr = projectKeys.length > 0 
    ? projectKeys.map(k => `'${k}'`).join(', ') 
    : "'Western Bypass', 'EPC ND-II Package-35B', 'Karki-Kaliagura', 'ATMS', 'Mining', 'Road Safety'";

  const systemPrompt = `You are an expert OCR and Document Understanding AI Agent.
Analyze the provided document (letter correspondence for a construction company) and extract the required fields exactly as specified in the schema.

Important instructions:
- The AI should never guess data. If a field value is not explicitly available or cannot be inferred with near certainty, return an empty string "".
- Return ONLY a structured JSON object matching the schema below.

JSON Schema format:
{
  "date_of_letter": "Extract letter date in M/D/YYYY format (Month/Day/Year). If not found, return empty string. Convert dates like 'July 16, 2026' or '16/07/26' to '7/16/2026'. Do NOT add leading zeros to month and day (e.g. use '7/9/2026' instead of '07/09/2026').",
  "reference_no": "Extract the letter Reference Number (usually prefix like Ref. No., Ref:, Letter No., etc.). If not found, return empty string.",
  "letter_from": "Extract the Sender organization/company name. The Sender is the company whose letterhead is at the top of page 1, or on whose behalf the letter is signed at the end (e.g. 'WESTERN SAGAR BYPASS PRIVATE LIMITED' or 'WSBPL'). Do NOT confuse it with the receiver listed under 'To,'. If not found, return empty string.",
  "letter_to": "Extract the Receiver organization/company name. The Receiver is the company/organization listed under 'To,' or 'To' at the beginning of the letter (e.g. 'National Highways Authority of India' or 'NHAI'). Do NOT confuse it with the sender on the letterhead. If not found, return empty string.",
  "subject": "Extract the complete subject of the letter. If not found, return empty string. IMPORTANT: Do NOT include the project name, project description, or project title in the subject! If the subject text in the letter includes the project name (e.g. 'Construction of 4-lane Greenfield western Bypass... Subject: Nomination of DRB Member...'), extract ONLY the actual subject ('Nomination of DRB Member...') and remove the project name completely from the subject field.",
  "project_name": "Identify the construction project name from the subject or letter body. You MUST choose ONLY one of these values: ${projectListStr}. If not matched, try to match to the closest configured project. If not found at all, return 'Others'.",
  "department": "Identify the department based on the letter content. You MUST choose ONLY one of these values: Planning, Design, Highway, Mining, Quality, Billing, Accounts, Survey, Land Acquisition, Structure, Electrical, Commercial, Procurement, Administration, Safety, Environment, HR, Store, Others. If you cannot identify the department, return 'Others'.",
  "letter_type": "Check who sent the letter (letter_from). If the sender is our company (defined as '${ourCompany}' or its common abbreviations/acronyms like 'WSBPL'), output 'Outward'. Otherwise, output 'Inward'.",
  "mode": "Identify the transmission mode. You MUST choose ONLY one of: 'Email', 'Courier', 'Hard Copy', 'Hand Delivery', 'Unknown'. Default is 'Unknown' if not mentioned.",
  "received_sent_by": "Extract the officer name/title/designation of the sender or receiver if available (e.g., 'Project Director', 'Executive Engineer', 'John Doe'), otherwise empty string.",
  "reply_due": "Extract the deadline date for the reply in M/D/YYYY format if explicitly mentioned in the text (e.g. 'submit reply by 7/25/2026'), otherwise empty string. Do NOT add leading zeros.",
  "reply_reference_no": "Extract any reference numbers of earlier letters, Letter of Award numbers, Concession Agreements, or other reference documents listed in the 'Reference:' section of the letter (e.g. 'MPDIV/44/2024-MP Division (E-270240)' or similar). If there are multiple, join them with a comma or semi-colon. If not found, return empty string."
}`;

  let messages = [];
  if (fileType === 'image') {
    messages = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analyze this image and extract fields as JSON.' },
          {
            type: 'image_url',
            image_url: { url: `data:${mimeType};base64,${fileContent.toString('base64')}` }
          }
        ]
      }
    ];
  } else if (fileType === 'images') {
    const contentParts = [
      { type: 'text', text: 'Analyze these rendered PDF pages and extract fields as JSON.' }
    ];
    fileContent.forEach(img => {
      contentParts.push({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType};base64,${img.buffer.toString('base64')}` }
      });
    });
    
    messages = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: contentParts
      }
    ];
  } else {
    messages = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Here is the text content extracted from the correspondence letter:\n\n---\n${fileContent}\n---\n\nAnalyze the text and extract fields as JSON.`
      }
    ];
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${openAiApiKey}`
    },
    body: JSON.stringify({
      model: 'gpt-4o',
      response_format: { type: 'json_object' },
      messages: messages,
      temperature: 0.1
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI API failed: ${errorText}`);
  }

  const result = await response.json();
  const content = result.choices[0].message.content;
  return JSON.parse(content);
}

/**
 * Searches the Google Sheet for a duplicate Reference No. in Column D
 * Returns the 1-based row index if found, or null if not found.
 */
async function checkDuplicate(referenceNo, spreadsheetId, accessToken, range = 'Sheet1!A:P') {
  if (!referenceNo) return null;
  
  const cleanRef = referenceNo.trim().toLowerCase();
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}`, {
    headers: { 'Authorization': `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    throw new Error(`Failed to read sheet for duplicate check: ${await response.text()}`);
  }

  const data = await response.json();
  const rows = data.values || [];

  // Column D is index 3 (4th column: Timestamp, Date, Scan, Ref No.)
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row && row[3] && row[3].trim().toLowerCase() === cleanRef) {
      return i + 1; // Return 1-based row number
    }
  }
  return null;
}

/**
 * Searches Google Sheet for the replyReferenceNo in Column D and updates its status
 */
async function updateParentLetter(replyReferenceNo, referenceNo, spreadsheetId, accessToken, range = 'Sheet1!A:P') {
  if (!replyReferenceNo || !referenceNo) return false;

  const cleanReplyRef = replyReferenceNo.trim().toLowerCase();
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}`, {
    headers: { 'Authorization': `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    throw new Error(`Failed to read sheet for reply mapping: ${await response.text()}`);
  }

  const data = await response.json();
  const rows = data.values || [];
  const sheetName = range.split('!')[0];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row && row[3] && row[3].trim().toLowerCase() === cleanReplyRef) {
      const rowNumber = i + 1;
      
      // Update Column N (Reply Reference No. - index 13 / Column 14) 
      // and Column O (Status - index 14 / Column 15)
      // Range: N{rowNumber}:O{rowNumber}
      console.log(`Mapping reply: updating row ${rowNumber} (Reference: ${replyReferenceNo}) to Closed, Reply Ref: ${referenceNo}`);
      
      const updateRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${sheetName}!N${rowNumber}:O${rowNumber}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            values: [[referenceNo, 'Closed']]
          })
        }
      );

      if (!updateRes.ok) {
        throw new Error(`Failed to update parent letter row: ${await updateRes.text()}`);
      }
      return true;
    }
  }
  return false;
}

/**
 * Inserts a new letter row into the Google Sheet
 */
async function insertRow(data, spreadsheetId, accessToken, range = 'Sheet1!A:P') {
  const sheetName = range.split('!')[0];
  const rowValues = [
    data.timestamp || '',
    data.date_of_letter || '',
    data.letter_scan_copy || '',
    data.reference_no || '',
    data.letter_from || '',
    data.letter_to || '',
    data.subject || '',
    data.project_name || '',
    data.department || '',
    data.letter_type || '',
    data.mode || '',
    data.received_sent_by || '',
    data.reply_due || '',
    data.reply_reference_no || '',
    data.status || 'Pending',
    data.remarks || ''
  ];

  const appendRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${sheetName}!A:P:append?valueInputOption=USER_ENTERED`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        values: [rowValues]
      })
    }
  );

  if (!appendRes.ok) {
    throw new Error(`Failed to insert row: ${await appendRes.text()}`);
  }
  return await appendRes.json();
}

/**
 * Orchestrates the full letter processing workflow
 */
async function processLetterWorkflow(filePath, config, logCallback = console.log) {
  const ext = path.extname(filePath).toLowerCase();
  let fileName = path.basename(filePath);
  if (fileName.startsWith('temp_')) {
    fileName = fileName.substring(5);
  }
  
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  logCallback(`Processing file: ${fileName} (${ext})`);
  
  const fileBuffer = fs.readFileSync(filePath);
  let mimeType = '';
  let fileType = 'text'; // 'text' or 'image'
  let extractedText = '';

  // 1. Handle different file extensions
  if (ext === '.docx') {
    mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    logCallback('Extracting text from DOCX...');
    extractedText = extractDocxText(filePath);
  } else if (ext === '.pdf') {
    mimeType = 'application/pdf';
    logCallback('Extracting text from PDF locally...');
    extractedText = await extractPdfText(fileBuffer);
    
    // Scanned PDF check: if extracted text is very short/empty, we render PDF to images locally and use Vision!
    if (!extractedText || extractedText.replace(/\s+/g, '').length < 150) {
      logCallback('Digital PDF text extraction returned empty or very short text. Treating as scanned PDF...');
      logCallback('Rendering PDF pages to images locally using Skia Canvas...');
      const pageImages = await renderPdfPagesToImages(fileBuffer);
      if (pageImages && pageImages.length > 0) {
        logCallback(`Successfully rendered ${pageImages.length} page(s) to images. Sending to GPT-4o Vision for visual OCR...`);
        fileType = 'images';
        extractedText = pageImages; // Pass the images array to analyzeLetter
      } else {
        logCallback('Warning: Local page rendering returned no images. Proceeding with empty text.');
      }
    }
  } else if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') {
    mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';
    fileType = 'image';
    logCallback('Treating file as image for GPT-4o Vision analysis...');
  } else {
    throw new Error(`Unsupported file type: ${ext}`);
  }

  // 2. Extract structured fields using OpenAI
  logCallback('Calling OpenAI GPT-4o to analyze letter details...');
  const analysisInput = fileType === 'image' || fileType === 'images' ? extractedText : extractedText;
  const extractedFields = await analyzeLetter(analysisInput, fileType, mimeType, config.openAiApiKey, config.ourCompany);
  
  logCallback('OpenAI analysis completed. Fields extracted:');
  logCallback(JSON.stringify(extractedFields, null, 2));

  // Validate reference number
  if (!extractedFields.reference_no) {
    logCallback('Warning: Reference number could not be extracted.');
  }

  // 3. Resolve project-specific configurations (Sheet, Folder, Apps Script URL)
  let googleSheetId = config.googleSheetId;
  let googleDriveFolderId = config.googleDriveFolderId;
  let googleAppsScriptUrl = config.googleAppsScriptUrl;

  const projects = readProjectsConfig();
  const matchedProject = projects[extractedFields.project_name];
  if (matchedProject) {
    logCallback(`Routing data to configured project: "${extractedFields.project_name}"`);
    if (matchedProject.googleSheetId) googleSheetId = matchedProject.googleSheetId;
    if (matchedProject.googleDriveFolderId) googleDriveFolderId = matchedProject.googleDriveFolderId;
    if (matchedProject.googleAppsScriptUrl) googleAppsScriptUrl = matchedProject.googleAppsScriptUrl;
  } else {
    logCallback(`No project-specific config found for: "${extractedFields.project_name}". Using default configuration.`);
  }

  // 4. Authenticate with Google for Drive upload and Sheets
  logCallback('Acquiring Google token for Drive upload and Sheets insertion...');
  const googleToken = await getGoogleAccessToken(config.googleEmail, config.googlePrivateKey, [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive'
  ]);

  // Dynamically resolve target sheet tab name
  const sheetName = await getFirstSheetName(googleSheetId, googleToken);
  logCallback(`Target sheet tab resolved to: "${sheetName}"`);
  const range = `${sheetName}!A:P`;

  // 5. Duplicate Check
  if (extractedFields.reference_no) {
    logCallback(`Checking for duplicate Reference No: "${extractedFields.reference_no}"...`);
    const duplicateRow = await checkDuplicate(extractedFields.reference_no, googleSheetId, googleToken, range);
    if (duplicateRow) {
      logCallback(`Duplicate found at row ${duplicateRow}. Aborting insert.`);
      return 'Letter already exists.';
    }
    logCallback('No duplicate found.');
  }

  // 6. Upload scan copy to Google Drive
  let fileUrl = 'Local File';
  try {
    logCallback('Uploading scan copy to Google Drive...');
    fileUrl = await uploadFileToDrive(fileName, fileBuffer, mimeType, googleToken, googleDriveFolderId, googleAppsScriptUrl);
    logCallback(`File uploaded successfully. Link: ${fileUrl}`);
  } catch (uploadErr) {
    logCallback(`Warning: Failed to upload file to Google Drive: ${uploadErr.message}. Storing 'Local File' instead.`);
  }

  // 7. Reply Mapping (if reply_reference_no is present)
  if (extractedFields.reply_reference_no && extractedFields.reference_no) {
    logCallback(`Processing reply mapping for parent Ref No: "${extractedFields.reply_reference_no}"...`);
    try {
      const updatedParent = await updateParentLetter(extractedFields.reply_reference_no, extractedFields.reference_no, googleSheetId, googleToken, range);
      if (updatedParent) {
        logCallback(`Successfully mapped reply: Parent record closed.`);
      } else {
        logCallback(`Parent Ref No: "${extractedFields.reply_reference_no}" not found in sheet. Skipping reply update.`);
      }
    } catch (replyErr) {
      logCallback(`Warning: Reply mapping failed: ${replyErr.message}`);
    }
  }

  // 8. Format current timestamp (M/D/YYYY HH:mm:ss)
  const now = new Date();
  const timestampMonth = now.getMonth() + 1;
  const timestampDay = now.getDate();
  const timestampYear = now.getFullYear();
  const timestampHours = String(now.getHours()).padStart(2, '0');
  const timestampMinutes = String(now.getMinutes()).padStart(2, '0');
  const timestampSeconds = String(now.getSeconds()).padStart(2, '0');
  const formattedTimestamp = `${timestampMonth}/${timestampDay}/${timestampYear} ${timestampHours}:${timestampMinutes}:${timestampSeconds}`;

  // Assemble full row record
  const finalRecord = {
    timestamp: formattedTimestamp,
    date_of_letter: formatToMDYYYY(extractedFields.date_of_letter) || '',
    reference_no: extractedFields.reference_no || '',
    letter_from: extractedFields.letter_from || '',
    letter_to: extractedFields.letter_to || '',
    subject: extractedFields.subject || '',
    project_name: extractedFields.project_name || '',
    department: extractedFields.department || 'Others',
    letter_type: extractedFields.letter_type || 'Inward',
    mode: extractedFields.mode || 'Unknown',
    received_sent_by: extractedFields.received_sent_by || '',
    reply_due: formatToMDYYYY(extractedFields.reply_due) || '',
    reply_reference_no: extractedFields.reply_reference_no || '',
    status: 'Pending',
    remarks: '',
    letter_scan_copy: fileUrl
  };

  // 9. Insert record in Google Sheet
  logCallback('Inserting new record in Google Sheets...');
  await insertRow(finalRecord, googleSheetId, googleToken, range);
  logCallback('Record inserted successfully.');

  return finalRecord;
}

module.exports = {
  extractDocxText,
  extractPdfText,
  getGoogleAccessToken,
  uploadFileToDrive,
  ocrViaGoogleDrive,
  analyzeLetter,
  checkDuplicate,
  updateParentLetter,
  insertRow,
  processLetterWorkflow
};
