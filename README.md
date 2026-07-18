# Letter Correspondence Management System

An intelligent AI-powered correspondence management system designed for construction companies. It reads incoming letters (PDF, scanned PDF, DOCX, JPG, PNG), extracts structured metadata using OpenAI's `gpt-4o` model, performs automated duplicate checks, maps reply letters, and inserts records into a target Google Sheet.

---

## Features

1. **Multi-Format Document Parsing**:
   - **Digital PDF**: Text extracted locally via `pdf-parse`.
   - **Scanned PDF**: Automatically processed using **Google Drive Cloud OCR** (converts the file to a temporary Google Document to extract text, ensuring zero native package installation errors).
   - **DOCX**: XML text parsed natively using Windows PowerShell.
   - **Images (JPG, PNG)**: Processed using **GPT-4o Vision** directly.
2. **Google Sheet Integration**:
   - Connects directly to the Google Sheet: [Target Spreadsheet](https://docs.google.com/spreadsheets/d/1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE/edit).
   - Appends structured records with a default status of `Pending`.
3. **Duplicate Prevention**:
   - Checks the spreadsheet's `Reference No.` column before inserting.
   - If the letter's Ref. No. already exists, it aborts insertion and returns `"Letter already exists."`
4. **Reply Mapping**:
   - If a letter contains a `reply_reference_no`, the system searches the sheet for the original letter.
   - It updates the original letter's status to `Closed` and records the new reply reference number.
5. **Interactive Web Dashboard & CLI**:
   - Drag-and-drop web dashboard with live process logs and visual data cards.
   - Streamlined command-line tool (`cli.js`) returning pure JSON.

---

## Setup Instructions

### Step 1: Google Cloud Service Account Credentials
To allow the system to read/write to Google Sheets and upload scans to Google Drive:
1. Create a Project in the [Google Cloud Console](https://console.cloud.google.com/).
2. Enable the **Google Sheets API** and **Google Drive API** for your project.
3. Create a **Service Account** under *IAM & Admin -> Service Accounts*.
4. Create and download a **JSON key** for the Service Account.
5. Move the downloaded JSON file to this directory and rename it to **`credentials.json`**.
6. **Critical**: Copy the service account's email address (e.g., `account@project.iam.gserviceaccount.com`).

### Step 2: Share Google Sheet & Drive Folder
1. Open the target Google Sheet: [https://docs.google.com/spreadsheets/d/1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE/edit](https://docs.google.com/spreadsheets/d/1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE/edit)
2. Click **Share** (top-right).
3. Paste the Service Account Email address and grant it **Editor** permissions.
4. If you wish to store copy scans in a specific Google Drive folder, open that folder in Drive, click **Share**, and grant the Service Account **Editor** permissions. Copy the Folder ID from the URL (the string after `folders/`).

### Step 3: Configure Environment Variables
Copy `.env.example` to `.env` in this directory:
```bash
copy .env.example .env
```
Fill in the configuration details:
- `OPENAI_API_KEY`: Your OpenAI API key (`sk-...`).
- `GOOGLE_SHEET_ID`: Target sheet ID (pre-filled with `1SyNzz3C29XP4Hio1Cg0-tFoqojhoxw0DoFtrV0y7yTE`).
- `GOOGLE_DRIVE_FOLDER_ID`: (Optional) The folder ID where letter PDFs/images will be uploaded.
- `OUR_COMPANY`: Used to identify Outward letters (default: `AICPL`).

*Note: Alternatively, you can enter these settings directly inside the Web UI dashboard.*

---

## How to Run

### Option A: Interactive Web UI Dashboard
1. Start the local server:
   ```bash
   agy-node server.js
   ```
2. Open your web browser and navigate to:
   ```
   http://localhost:3000
   ```
3. Enter or verify your configuration, then drag & drop any document file (PDF, DOCX, JPG, PNG) into the upload zone to process it. Watch the live console execute the duplicate checks and Sheets insert!

### Option B: Command Line Interface (CLI)
You can run the script programmatically via the command line. It outputs only the final structured JSON on success (progress logs are redirected to standard error):
```bash
agy-node cli.js "C:\path\to\your\letter.pdf"
```

**Outputs:**
- A formatted JSON object containing the extracted properties.
- `Letter already exists.` if the letter's reference number already exists in the sheet.
