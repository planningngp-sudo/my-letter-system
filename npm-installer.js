const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

async function installPackage(name, version = 'latest') {
  const nodeModulesPath = path.join(__dirname, 'node_modules');
  const packagePath = path.join(nodeModulesPath, name);
  
  if (fs.existsSync(packagePath)) {
    return;
  }
  
  console.log(`Installing package ${name}@${version}...`);
  if (!fs.existsSync(nodeModulesPath)) {
    fs.mkdirSync(nodeModulesPath, { recursive: true });
  }
  
  try {
    // 1. Fetch package metadata to get tarball URL
    const metaUrl = `https://registry.npmjs.org/${name}/${version}`;
    const res = await fetch(metaUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch metadata for ${name}: ${res.statusText}`);
    }
    const meta = await res.json();
    const tarballUrl = meta.dist.tarball;
    
    const tarballName = `${name.replace(/\//g, '-')}-${meta.version}.tgz`;
    const tarballPath = path.join(nodeModulesPath, tarballName);
    
    // 2. Download tarball
    console.log(`Downloading ${tarballUrl}...`);
    const tarballRes = await fetch(tarballUrl);
    if (!tarballRes.ok) {
      throw new Error(`Failed to download tarball: ${tarballRes.statusText}`);
    }
    const arrayBuffer = await tarballRes.arrayBuffer();
    fs.writeFileSync(tarballPath, Buffer.from(arrayBuffer));
    
    // 3. Extract tarball using built-in tar.exe
    const targetExtractDir = path.join(nodeModulesPath, `temp_${name.replace(/\//g, '-')}`);
    if (!fs.existsSync(targetExtractDir)) {
      fs.mkdirSync(targetExtractDir, { recursive: true });
    }
    
    console.log(`Extracting to ${targetExtractDir}...`);
    execSync(`tar -xf "${tarballPath}" -C "${targetExtractDir}"`);
    
    // Npm tarballs extract into a "package" directory. Move it to the correct name
    const extractedPackageDir = path.join(targetExtractDir, 'package');
    
    if (!fs.existsSync(extractedPackageDir)) {
      throw new Error(`Tarball did not contain expected 'package' folder`);
    }
    
    // If it's a scoped package (e.g. @google/generative-ai), we need to create the scope folder
    if (name.startsWith('@')) {
      const scopeDir = path.join(nodeModulesPath, name.split('/')[0]);
      if (!fs.existsSync(scopeDir)) {
        fs.mkdirSync(scopeDir, { recursive: true });
      }
    }
    
    fs.renameSync(extractedPackageDir, packagePath);
    
    // Clean up
    fs.rmSync(targetExtractDir, { recursive: true, force: true });
    fs.unlinkSync(tarballPath);
    console.log(`Successfully installed ${name}@${meta.version}`);
  } catch (err) {
    console.error(`Error installing ${name}:`, err.message);
    throw err;
  }
}

// If run directly
if (require.main === module) {
  const pkg = process.argv[2];
  if (!pkg) {
    console.log('Usage: agy-node npm-installer.js <package-name>');
    process.exit(1);
  }
  installPackage(pkg).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { installPackage };
