// A packaged build must never derive its workspace from __dirname. In an asar that
// path is inside the archive (mkdirSync throws and the app dies with an error
// dialog); in a portable build it is a temp extraction that vanishes on exit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const entry = fs.readFileSync(path.join(root, 'electron-entry.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the workspace is resolved from the runtime, not from __dirname alone', () => {
  assert.match(entry, /function resolveWorkspaceDir\(\)/, 'there is an explicit resolver');
  const resolver = entry.slice(entry.indexOf('function resolveWorkspaceDir()'));
  const body = resolver.slice(0, resolver.indexOf('function ensureInstanceWorkspace'));

  assert.match(body, /process\.env\.IEXA_WORKSPACE/, 'an explicit override still wins');
  assert.match(body, /workspace-path\.txt/, 'a pointer can share an existing workspace');
  assert.match(body, /app\.isPackaged/, 'a packaged build falls back to appData');
  assert.match(body, /app\.getPath\('appData'\)/, 'never inside app.asar');
  // The portable build used to drop an IEXA-WIN-data folder next to the exe. On a
  // desktop that looked like the app had lost every conversation, so the branch is
  // gone for good.
  assert.doesNotMatch(body, /PORTABLE_EXECUTABLE_DIR/, 'no data folder beside the executable');
  // The dev fallback stays last: it is the only case where __dirname is writable.
  const devAt = body.indexOf("path.join(__dirname, 'workspace')");
  assert.ok(devAt > body.indexOf('app.isPackaged'), 'the __dirname path is the last resort');
});

test('the exe and the installer carry the app icon', () => {
  // Without an explicit icon electron-builder embeds the generic Electron mark:
  // the desktop shortcut then shows a blank page icon instead of the fox.
  assert.equal(pkg.build.icon, 'resources/icon.ico', 'the build-wide icon is set');
  assert.equal(pkg.build.win.icon, 'resources/icon.ico', 'the Windows target overrides it too');
  const ico = path.join(root, 'resources', 'icon.ico');
  assert.ok(fs.existsSync(ico), 'the icon file exists');
  // A valid .ico starts with 0,0,1,0 and declares at least one image.
  const head = fs.readFileSync(ico).subarray(0, 6);
  assert.equal(head.readUInt16LE(0), 0, 'reserved field');
  assert.equal(head.readUInt16LE(2), 1, 'type: icon');
  assert.ok(head.readUInt16LE(4) >= 5, 'several sizes are packed: ' + head.readUInt16LE(4));
});

test('a portable build is declared with a stable artifact name', () => {
  assert.equal(pkg.build.portable.artifactName, 'IEXA-WIN-Portable-${version}.${ext}');
  assert.equal(pkg.scripts['dist:portable'], 'npm run build && electron-builder --win portable --publish never');
  // The installer target must survive: both are shipped.
  assert.equal(pkg.build.win.target, 'nsis');
  assert.ok(pkg.build.nsis.artifactName.includes('Setup'));
});

test('desktop builds exclude stale editor and Git outputs while keeping shared modules', () => {
  const { excludedFromApp } = require('../scripts/package-production.cjs');
  const lock = require('../package-lock.json').packages;
  assert.deepEqual(lock[''].dependencies, pkg.dependencies);
  assert.equal(pkg.dependencies['monaco-editor'], undefined);
  assert.equal(lock['node_modules/monaco-editor'], undefined);
  assert.doesNotMatch(pkg.build.asarUnpack.join('\n'), /formatters|language-services/);
  for (const file of [
    'dist/main/ide', 'dist/main/ide/FileWorkspace.js', 'dist/main/git/GitService.d.ts.map',
    'dist\\main\\api\\GitRoutes.js', 'resources/ide-host.cjs', 'resources/formatters/manifest.json',
    'resources/language-services/pyright/dist/server.js', 'src/renderer/services/IDEWorkspace.js',
    'src/renderer/components/IDEChanges.css', 'src/renderer/vendor/monaco/vs/loader.js',
    'src/renderer/vendor/monaco-LICENSE', 'node_modules/monaco-editor/package.json',
  ]) assert.ok(excludedFromApp(file), file);
  for (const file of [
    'dist/main/agent/AgentLoop.js', 'dist/main/terminals/TerminalManager.js', 'resources/pet-preload.js',
    'src/renderer/services/ProjectFileIcons.js', 'src/renderer/vendor/file-icons/git.svg',
    'src/renderer/services/FilesPanel.js', 'src/renderer/services/TerminalPanel.js',
    'src/renderer/vendor/github.min.css', 'node_modules/node-pty/package.json',
  ]) assert.equal(excludedFromApp(file), false, file);
});

test('the packaged payload still carries the desktop agent and native modules', () => {
  const unpacked = pkg.build.asarUnpack.join('\n');
  assert.match(unpacked, /desktop-agent\/publish/, 'the UIA agent cannot live inside an asar');
  assert.match(unpacked, /node-pty/, 'node-pty ships prebuilt binaries');
  for (const entryPoint of ['dist/**/*', 'src/renderer/**/*', 'electron-entry.js', 'preload.js', 'resources/**/*']) {
    assert.ok(pkg.build.files.includes(entryPoint), `files is missing ${entryPoint}`);
  }
});
