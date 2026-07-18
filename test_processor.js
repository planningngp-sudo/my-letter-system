const processor = require('./processor');
const path = require('path');
const fs = require('fs');

async function runTests() {
  console.log('--- STARTING PROCESSOR TESTS ---');
  
  // Test 1: DOCX Parsing
  console.log('\nTest 1: Testing PowerShell DOCX text extraction...');
  try {
    const docxPath = path.join(__dirname, 'mock_letter.docx');
    const text = processor.extractDocxText(docxPath);
    console.log('DOCX text successfully extracted:');
    console.log(`"${text}"`);
    if (text.includes('Western Bypass')) {
      console.log('✅ Test 1 Passed!');
    } else {
      console.log('❌ Test 1 Failed: Content mismatch');
    }
  } catch (err) {
    console.error('❌ Test 1 Failed with error:', err.message);
  }

  // Test 2: PDF Parsing Environment (requires DOMMatrix polyfill test)
  console.log('\nTest 2: Testing pdf-parse library setup...');
  try {
    // Check if pdf-parse can be invoked
    const dummyBuffer = Buffer.from('%PDF-1.4 ... dummy content ...');
    // It should fail or parse with empty/error, but it shouldn't throw a ReferenceError about DOMMatrix
    try {
      await processor.extractPdfText(dummyBuffer);
      console.log('pdf-parse processed buffer (likely invalid PDF, which is expected)');
    } catch (e) {
      if (e.message.includes('DOMMatrix')) {
        throw e;
      }
      console.log('pdf-parse handled dummy buffer correctly (error was expected for invalid PDF):', e.message);
    }
    console.log('✅ Test 2 Passed!');
  } catch (err) {
    console.error('❌ Test 2 Failed with error:', err.message);
  }
}

runTests().catch(console.error);
