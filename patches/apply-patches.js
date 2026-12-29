/**
 * @license
 * Copyright 2020 Balena Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const patchesDir = 'patches';

/**
 * Run the patch-package tool in a child process and wait for it to finish
 * @param {string} patchDir
 */
async function patchPackage(patchDir) {
	// Equivalent to: `npx patch-package --patch-dir $patchDir`
	const result = await execFileAsync('node', [
		path.join('node_modules', 'patch-package', 'index.js'),
		'--patch-dir',
		patchDir,
	]);
	for (const out of [result.stdout, result.stderr]) {
		if (out) {
			if (out.includes('ERROR') || out.includes('Failed to apply')) {
				throw new Error(out);
			} else {
				console.error(out);
			}
		}
	}
}

/**
 * Apply patch files found in the following directories, if they exist:
 *   * patches/before-all - applied before all other patches
 *   * patches/all        - patch files common to all platforms
 *   * patches/unix       - patch files for Linux and macOS
 *   * patches/darwin     - patch files for macOS only
 *   * patches/linux      - patch files for Linux only
 *   * patches/win32      - patch files for Windows only
 */
async function applyPatches() {
	const isUnix = ['linux', 'darwin'].includes(process.platform);
	const patchDirs = [
		path.join(patchesDir, 'before-all'),
		path.join(patchesDir, 'all'),
		...(isUnix ? [path.join(patchesDir, 'unix')] : []),
		path.join(patchesDir, process.platform),
	];
	for (const patchDir of patchDirs) {
		if (fs.existsSync(patchDir)) {
			console.error(`Applying patches from "${patchDir}"...`);
			await patchPackage(patchDir);
		}
	}
}

/**
 * List patch files for production dependencies: any `.patch` file under
 * `patches/` whose name does not end in `.dev.patch`, for every platform.
 * @returns {string[]}
 */
function findProductionPatches() {
	if (!fs.existsSync(patchesDir)) {
		return [];
	}
	return fs
		.readdirSync(patchesDir, { recursive: true })
		.map((file) => path.join(patchesDir, String(file)))
		.filter((file) => file.endsWith('.patch') && !file.endsWith('.dev.patch'));
}

async function run() {
	// Patches are applied in `prepare`, which npm does not run for end users
	// (`npm i -g balena-cli`), and patch-package is a devDependency. That only
	// works while every patch is for a devDependency (`.dev.patch`). Fail every
	// developer and CI install as soon as a production patch is added.
	const productionPatches = findProductionPatches();
	if (productionPatches.length > 0) {
		console.error(
			[
				'These patches are for production dependencies:',
				...productionPatches.map((file) => `  ${file}`),
				'',
				'They would not be applied for end users, because patches are',
				'applied in the `prepare` script, which npm does not run when',
				'balena-cli is installed from the registry. Either:',
				'  * if the patch is only needed for development or packaging,',
				'    rename it to end in `.dev.patch`; or',
				'  * to patch end-user installs, in package.json:',
				'    1. move `patch-package` back to `dependencies`;',
				'    2. run `node patches/apply-patches.js` from `postinstall`',
				'       instead of `prepare`;',
				'    3. replace `patches/apply-patches.js` in `files` with',
				'       `patches/` and `!patches/**/*.dev.patch`;',
				'    4. remove this check.',
			].join('\n'),
		);
		process.exitCode = 1;
		return;
	}

	const patchPackagePath = path.join(
		'node_modules',
		'patch-package',
		'index.js',
	);
	if (!fs.existsSync(patchPackagePath)) {
		// Production install, such as the one `oclif pack` runs in its
		// workspace: devDependencies, including patch-package, are not
		// installed. All patches are `.dev.patch` files for devDependencies
		// (checked above), so there is nothing to do.
		console.error('patch-package not installed; skipping patches');
		return;
	}
	try {
		await applyPatches();
	} catch (err) {
		console.error(`Failed to apply some patches:\n${err}`);
		process.exitCode = 1;
	}
}

run();
