/**
 * @license
 * Copyright 2019 Balena Ltd.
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

import { run as oclifRun } from '@oclif/core';
import { exec, execFile } from 'child_process';
import type { Stats } from 'fs';
import * as fs from 'fs-extra';
import { promises as fsAsync } from 'fs';
import * as klaw from 'klaw';
import * as path from 'path';
import { promisify } from 'util';
import { notarize } from '@electron/notarize';

import { GlobSync } from 'glob';

import { loadPackageJson, ROOT, whichSpawn } from './utils';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

export const packageJSON = loadPackageJson();
export const version = 'v' + packageJSON.version;
const arch = process.arch;

const getSHA = async () => {
	if (process.env.REF_SHA) {
		return process.env.REF_SHA.trim().slice(0, 7);
	}
	const { stdout } = await execAsync('git rev-parse --short=7 HEAD');
	return stdout.trim();
};

function dPath(...paths: string[]) {
	return path.join(ROOT, 'dist', ...paths);
}

interface PathByPlatform {
	[platform: string]: string;
}
const getOclifInstallersOriginalNames = async (): Promise<PathByPlatform> => {
	const sha = await getSHA();
	return {
		darwin: dPath('macos', `balena-${version}-${sha}-${arch}.pkg`),
		win32: dPath('win32', `balena-${version}-${sha}-${arch}.exe`),
	};
};

const renamedOclifInstallers: PathByPlatform = {
	darwin: dPath(`balena-cli-${version}-macOS-${arch}-installer.pkg`),
	win32: dPath(`balena-cli-${version}-windows-${arch}-installer.exe`),
};

const getOclifStandaloneOriginalNames = async (): Promise<PathByPlatform> => {
	const sha = await getSHA();
	return {
		linux: dPath(`balena-${version}-${sha}-linux-${arch}.tar.gz`),
		darwin: dPath(`balena-${version}-${sha}-darwin-${arch}.tar.gz`),
		win32: dPath(`balena-${version}-${sha}-win32-${arch}.tar.gz`),
	};
};

const renamedOclifStandalone: PathByPlatform = {
	linux: dPath(`balena-cli-${version}-linux-${arch}-standalone.tar.gz`),
	darwin: dPath(`balena-cli-${version}-macOS-${arch}-standalone.tar.gz`),
	win32: dPath(`balena-cli-${version}-windows-${arch}-standalone.tar.gz`),
};

async function pruneUnusedPrebuilds(): Promise<void> {
	console.log('Pruning unused prebuild directories...');

	// Remove all prebuilds/ under bare-* packages (unused on Node.js)
	for (const dir of new GlobSync('node_modules/**/bare-*/prebuilds').found) {
		console.log('Removing bare-* prebuilds:', dir);
		await fs.remove(dir);
	}

	// Remove ios-* and android-* prebuild directories (irrelevant platforms)
	for (const dir of new GlobSync('node_modules/**/prebuilds/{ios-*,android-*}')
		.found) {
		console.log('Removing mobile prebuilds:', dir);
		await fs.remove(dir);
	}
}

/**
 * Find the directory of package `name` the way Node.js would when it is
 * required from `fromDir`, without looking above `stopAt`.
 */
function resolvePackageDir(
	name: string,
	fromDir: string,
	stopAt: string,
): string | undefined {
	let dir = fromDir;
	for (;;) {
		const candidate = path.join(dir, 'node_modules', name);
		if (fs.existsSync(path.join(candidate, 'package.json'))) {
			return fs.realpathSync(candidate);
		}
		const parent = path.dirname(dir);
		if (dir === stopAt || parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

/**
 * Collect the directories of every installed package reachable from
 * `startDirs`, following dependencies, optionalDependencies and
 * peerDependencies. The edge `skipEdge.from -> skipEdge.to` is not followed.
 */
function collectReachable(
	startDirs: string[],
	stopAt: string,
	skipEdge?: { from: string; to: string },
): Set<string> {
	const seen = new Set<string>();
	const stack = [...startDirs];
	while (stack.length > 0) {
		const dir = stack.pop()!;
		if (seen.has(dir)) {
			continue;
		}
		seen.add(dir);
		const pkg = fs.readJsonSync(path.join(dir, 'package.json'));
		const names = Object.keys({
			...pkg.dependencies,
			...pkg.optionalDependencies,
			...pkg.peerDependencies,
		});
		for (const name of names) {
			const depDir = resolvePackageDir(name, dir, stopAt);
			if (depDir && !(dir === skipEdge?.from && depDir === skipEdge.to)) {
				stack.push(depDir);
			}
		}
	}
	return seen;
}

/**
 * Remove the commands that the package in `pkgDir` installed into the
 * `node_modules/.bin` folder next to it: a link on Linux and macOS, and
 * `.cmd` and `.ps1` wrappers on Windows. Left in place, a link to a removed
 * package is broken and makes oclif fail when it copies the workspace.
 */
async function removePackageBins(pkgDir: string): Promise<void> {
	const pkg = fs.readJsonSync(path.join(pkgDir, 'package.json'));
	const names =
		typeof pkg.bin === 'string'
			? [pkg.name.split('/').pop()]
			: Object.keys(pkg.bin ?? {});
	const marker = `${path.sep}node_modules${path.sep}`;
	const binDir = path.join(
		pkgDir.slice(0, pkgDir.lastIndexOf(marker)),
		'node_modules',
		'.bin',
	);
	for (const name of names) {
		for (const file of [name, `${name}.cmd`, `${name}.ps1`]) {
			const target = path.join(binDir, file);
			if (fs.existsSync(target) || isSymlink(target)) {
				console.log('Removing', target);
				await fs.remove(target);
			}
		}
	}
}

function isSymlink(file: string): boolean {
	try {
		return fs.lstatSync(file).isSymbolicLink();
	} catch {
		return false;
	}
}

/** List symbolic links under `dir` whose target does not exist. */
async function findBrokenLinks(dir: string): Promise<string[]> {
	const entries = await fsAsync.readdir(dir, {
		recursive: true,
		withFileTypes: true,
	});
	return entries
		.filter((entry) => entry.isSymbolicLink())
		.map((entry) => path.join(entry.parentPath, entry.name))
		.filter((link) => !fs.existsSync(link));
}

/**
 * Remove `@sentry/bundler-plugins` and the packages only it uses (the
 * `sentry` CLI package, `oxc-parser` and its native binding, etc., about
 * 32 MB) from the standalone package.
 *
 * `@sentry/node` v11 lists it as a dependency, but only its `./vite`,
 * `./rollup`, `./webpack` and `./esbuild` entry points use it; the CLI only
 * loads the main entry. Sentry plans to make it an optional peer dependency
 * in v12, after which this step can be deleted:
 * https://github.com/getsentry/sentry-javascript/issues/24849
 *
 * Runs in the oclif workspace (current directory), via the `pretarball`
 * script. Only packages reachable from `@sentry/bundler-plugins` and from
 * nothing else are removed. The build fails if `@sentry/node` cannot be
 * loaded afterwards.
 */
export async function pruneSentryBundlerPlugins(): Promise<void> {
	const root = fs.realpathSync(process.cwd());
	const sentryNode = resolvePackageDir('@sentry/node', root, root);
	const bundlerPlugins =
		sentryNode &&
		resolvePackageDir('@sentry/bundler-plugins', sentryNode, root);
	if (!sentryNode || !bundlerPlugins) {
		console.log('@sentry/bundler-plugins not installed; nothing to prune');
		return;
	}

	const rootPkg = fs.readJsonSync(path.join(root, 'package.json'));
	const rootDeps = Object.keys({
		...rootPkg.dependencies,
		...rootPkg.optionalDependencies,
	})
		.map((name) => resolvePackageDir(name, root, root))
		.filter((dir): dir is string => dir != null);

	const stillNeeded = collectReachable(rootDeps, root, {
		from: sentryNode,
		to: bundlerPlugins,
	});
	const candidates = collectReachable([bundlerPlugins], root);
	const toRemove = [...candidates].filter((dir) => !stillNeeded.has(dir));

	if (!toRemove.includes(bundlerPlugins)) {
		console.log(
			'@sentry/bundler-plugins is used by another package; not pruning it',
		);
		return;
	}
	for (const dir of toRemove) {
		await removePackageBins(dir);
	}
	for (const dir of toRemove) {
		console.log('Removing', path.relative(root, dir));
		await fs.remove(dir);
	}
	const brokenLinks = await findBrokenLinks(path.join(root, 'node_modules'));
	if (brokenLinks.length > 0) {
		throw new Error(
			`Pruning left broken links that would break packaging:\n${brokenLinks.join('\n')}`,
		);
	}

	// Fail the build if a future @sentry/node starts loading the removed
	// packages from its main entry point.
	await execFileAsync(process.execPath, ['-e', "require('@sentry/node')"], {
		cwd: root,
	});
	console.log(`Removed ${toRemove.length} packages; @sentry/node still loads`);
}

/** File name endings that nothing loads at runtime. */
const UNUSED_FILE_SUFFIXES = [
	// Source maps: only read with `--enable-source-maps`, which the CLI does
	// not use, and Sentry does not read them either.
	'.js.map',
	'.cjs.map',
	'.mjs.map',
	'.d.ts.map',
	'.css.map',
	// Type definitions
	'.d.ts',
	'.d.mts',
	'.d.cts',
	// Docs
	'.md',
	'.markdown',
];

/** Licence and notice files are kept even when they end in `.md`. */
const KEEP_FILE_PREFIXES = ['license', 'licence', 'notice', 'copying'];

/**
 * Some packages have no licence file and state their licence only in the
 * README. Licences such as MIT and BSD require that notice to ship with the
 * code, so a README is kept when its folder has no licence file.
 */
const README_PREFIX = 'readme';

/**
 * date-fns locales other than the default (en-US), which `formatDuration`
 * loads via `_lib/defaultLocale`. The CLI imports no other locale. Remove this
 * once date-fns is replaced with native APIs.
 */
const DATE_FNS_LOCALES_KEPT = ['_lib', 'en-US'];

/**
 * Remove files from `node_modules` that are never loaded at runtime (source
 * maps, type definitions, docs) and unused date-fns locales, from the
 * standalone package. Licence files are kept, and so is a README when it is
 * the package's only licence notice.
 *
 * Runs in the oclif workspace (current directory), via the `pretarball`
 * script.
 */
export async function pruneUnusedFiles(): Promise<void> {
	const nodeModules = path.join(process.cwd(), 'node_modules');
	let count = 0;
	let bytes = 0;
	const sizeOf = async (target: string): Promise<number> => {
		const stats = await fsAsync.lstat(target);
		if (!stats.isDirectory()) {
			return stats.size;
		}
		let total = 0;
		for (const name of await fsAsync.readdir(target)) {
			total += await sizeOf(path.join(target, name));
		}
		return total;
	};
	const remove = async (target: string) => {
		bytes += await sizeOf(target);
		await fs.remove(target);
		count++;
	};
	const licenceFileByDir = new Map<string, boolean>();
	const hasLicenceFile = async (dir: string): Promise<boolean> => {
		let found = licenceFileByDir.get(dir);
		if (found === undefined) {
			const names = await fsAsync.readdir(dir);
			found = names.some((n) =>
				KEEP_FILE_PREFIXES.some((prefix) => n.toLowerCase().startsWith(prefix)),
			);
			licenceFileByDir.set(dir, found);
		}
		return found;
	};

	const entries = await fsAsync.readdir(nodeModules, {
		recursive: true,
		withFileTypes: true,
	});
	for (const entry of entries) {
		if (!entry.isFile()) {
			continue;
		}
		const name = entry.name.toLowerCase();
		if (
			!UNUSED_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
			KEEP_FILE_PREFIXES.some((prefix) => name.startsWith(prefix))
		) {
			continue;
		}
		if (
			name.startsWith(README_PREFIX) &&
			!(await hasLicenceFile(entry.parentPath))
		) {
			continue;
		}
		await remove(path.join(entry.parentPath, entry.name));
	}

	for (const localeDir of new GlobSync('node_modules/**/date-fns/locale')
		.found) {
		for (const name of await fsAsync.readdir(localeDir)) {
			if (!DATE_FNS_LOCALES_KEPT.some((kept) => name.startsWith(kept))) {
				await remove(path.join(localeDir, name));
			}
		}
	}

	console.log(
		`Removed ${count} unused files and folders (${(bytes / 1e6).toFixed(1)} MB)`,
	);
}

export async function signFilesForNotarization() {
	console.log('Signing files for notarization');
	// If signFilesForNotarization is called on the test CI environment (which will not set CSC_LINK)
	// then we skip the signing process.
	if (process.platform !== 'darwin' || !process.env.CSC_LINK) {
		console.log('Skipping signing for notarization');
		return;
	}

	await pruneUnusedPrebuilds();
	console.log('Deleting unneeded zip files...');
	await new Promise((resolve, reject) => {
		klaw('node_modules/')
			.on('data', (item: { path: string; stats: Stats }) => {
				if (!item.stats.isFile()) {
					return;
				}
				if (path.basename(item.path).endsWith('.node.bak')) {
					console.log('Removing pkg .node.bak file', item.path);
					fs.unlinkSync(item.path);
				}
				if (
					path.basename(item.path).endsWith('.zip') &&
					path.dirname(item.path).includes('test')
				) {
					console.log('Removing zip', item.path);
					fs.unlinkSync(item.path);
				}
			})
			.on('end', resolve)
			.on('error', reject);
	});
	// Collect all .node and .bare native binaries, then sign sequentially.
	// Signing must happen after the walk completes — an async callback inside
	// klaw's EventEmitter would silently swallow codesign failures.
	const nativeBinaries: string[] = [];
	await new Promise((resolve, reject) => {
		klaw('node_modules/')
			.on('data', (item: { path: string; stats: Stats }) => {
				if (!item.stats.isFile()) {
					return;
				}
				const name = path.basename(item.path);
				if (name.endsWith('.node') || name.endsWith('.bare')) {
					nativeBinaries.push(item.path);
				}
			})
			.on('end', resolve)
			.on('error', reject);
	});
	if (nativeBinaries.length === 0) {
		throw new Error(
			'No .node or .bare files found in node_modules/ -- is the build directory correct?',
		);
	}
	console.log(`Signing ${nativeBinaries.length} .node and .bare files...`);
	for (const filePath of nativeBinaries) {
		console.log('running command:', 'codesign', [
			'-d',
			'-f',
			'-s',
			'Developer ID Application: Balena Ltd (66H43P8FRG)',
			filePath,
		]);
		await whichSpawn('codesign', [
			'-d',
			'-f',
			'-s',
			'Developer ID Application: Balena Ltd (66H43P8FRG)',
			filePath,
		]);
	}
	console.log('Signing other binaries...');
	console.log('running command:', 'codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/denymount/bin/denymount',
	]);
	await whichSpawn('codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/denymount/bin/denymount',
	]);
	console.log('running command:', 'codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/macmount/bin/macmount',
	]);
	await whichSpawn('codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/macmount/bin/macmount',
	]);
	console.log('running command:', 'codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/@balena/compose-parser/bin/balena-compose-parser',
	]);
	await whichSpawn('codesign', [
		'-d',
		'-f',
		'--options=runtime',
		'-s',
		'Developer ID Application: Balena Ltd (66H43P8FRG)',
		'node_modules/@balena/compose-parser/bin/balena-compose-parser',
	]);
}

export async function runOclifCommand(cmd: string, opts: string[]) {
	const oclifPath = path.join(ROOT, 'node_modules', 'oclif');
	console.log('=======================================================');
	console.log(`oclif ${cmd} ${opts.join(' ')}`);
	console.log(`cwd="${process.cwd()}" ROOT="${ROOT}"`);
	console.log('=======================================================');
	await oclifRun([cmd].concat(...opts), oclifPath);
}

export async function buildStandalone() {
	console.log(`Building standalone tarball for CLI ${version}`);
	fs.rmSync('./tmp', { recursive: true, force: true });
	fs.rmSync('./dist', { recursive: true, force: true });
	fs.mkdirSync('./dist');

	const sha = await getSHA();
	try {
		let packOpts = ['-r', ROOT, '--sha', sha, '--no-xz'];
		if (process.platform === 'darwin') {
			packOpts = packOpts.concat('--targets', `darwin-${arch}`);
		} else if (process.platform === 'win32') {
			packOpts = packOpts.concat('--targets', 'win32-x64');
		} else if (process.platform === 'linux') {
			packOpts = packOpts.concat('--targets', `linux-${arch}`);
		}

		console.log(`Building tarballs ${version}`);
		// oclif pack:tarballs -r <ROOT> --no-xz --targets <platform>
		await runOclifCommand('pack:tarballs', packOpts);

		if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
			console.log(`Uploading to S3 Bucket ${version}`);
			// oclif upload:tarballs -r <ROOT> --no-xz --targets <platform>
			await runOclifCommand('upload:tarballs', packOpts);
			console.log(`Done promoting ${version}`);
		} else {
			console.warn('Skipping upload to S3 Bucket and promotion');
		}

		await renameStandalone();

		console.log(`Standalone tarball package build completed`);
	} catch (error) {
		console.error(`Error creating or testing standalone tarball package`);
		throw error;
	}
}

async function renameInstallers() {
	const oclifInstallers = await getOclifInstallersOriginalNames();
	if (await fs.pathExists(oclifInstallers[process.platform])) {
		await fs.copyFile(
			oclifInstallers[process.platform],
			renamedOclifInstallers[process.platform],
		);
	}
}

async function renameStandalone() {
	const oclifStandalone = await getOclifStandaloneOriginalNames();
	if (await fs.pathExists(oclifStandalone[process.platform])) {
		await fs.rename(
			oclifStandalone[process.platform],
			renamedOclifStandalone[process.platform],
		);
	}
}

/**
 * If the CSC_LINK and CSC_KEY_PASSWORD env vars are set, digitally sign the
 * executable installer using Microsoft SignTool.exe (Sign Tool)
 * https://learn.microsoft.com/en-us/dotnet/framework/tools/signtool-exe
 */
async function signWindowsInstaller() {
	if (process.env.SM_CODE_SIGNING_CERT_SHA1_HASH) {
		const exeName = (await getOclifInstallersOriginalNames())[process.platform];
		console.log(`Signing installer "${exeName}"`);
		// trust ...
		await execFileAsync('signtool.exe', [
			'sign',
			'-sha1',
			process.env.SM_CODE_SIGNING_CERT_SHA1_HASH,
			'-tr',
			// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
			process.env.TIMESTAMP_SERVER || 'http://timestamp.comodoca.com',
			'-td',
			'SHA256',
			'-fd',
			'SHA256',
			'-d',
			`balena-cli ${version}`,
			exeName,
		]);
		// ... but verify
		await execFileAsync('signtool.exe', ['verify', '-pa', '-v', exeName]);
	} else {
		console.log(
			'Skipping installer signing step because CSC_* env vars are not set',
		);
	}
}

/**
 * Wait for Apple Installer Notarization to continue
 */
async function notarizeMacInstaller(): Promise<void> {
	// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
	const teamId = process.env.XCODE_APP_LOADER_TEAM_ID || '66H43P8FRG';
	const appleId =
		// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
		process.env.XCODE_APP_LOADER_EMAIL || 'accounts+apple@balena.io';
	const appleIdPassword = process.env.XCODE_APP_LOADER_PASSWORD;
	const appPath = (await getOclifInstallersOriginalNames())[process.platform];
	console.log(`Notarizing file "${appPath}"`);

	if (appleIdPassword && teamId) {
		await notarize({
			tool: 'notarytool',
			teamId,
			appPath,
			appleId,
			appleIdPassword,
		});
	}
}

async function uploadInstaller(cmd: string, packOpts: string[]) {
	if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
		console.log(`Uploading ${cmd} installer to S3 Bucket ${version}`);
		// oclif upload:{cmd} -r <ROOT> --no-xz --targets <platform>
		await runOclifCommand(`upload:${cmd}`, packOpts);
	} else {
		console.warn('Skipping upload to S3 Bucket');
	}
}

/**
 * Run the `oclif pack:win` or `pack:macos` command (depending on the value
 * of process.platform) to generate the native installers (which end up under
 * the 'dist' folder). There are some harcoded options such as selecting only
 * 64-bit binaries under Windows.
 */
export async function buildOclifInstaller() {
	const sha = await getSHA();
	let packOS = '';
	let packOpts = ['-r', ROOT, '--sha', sha];
	if (process.platform === 'darwin') {
		packOS = 'macos';
		packOpts = packOpts.concat('--targets', `darwin-${arch}`);
	} else if (process.platform === 'win32') {
		packOS = 'win';
		packOpts = packOpts.concat('--targets', 'win32-x64');
	}
	if (packOS) {
		console.log(`Building oclif installer for CLI ${version}`);
		const packCmd = `pack:${packOS}`;
		const dirs = [path.join(ROOT, 'dist', packOS)];
		if (packOS === 'win') {
			dirs.push(path.join(ROOT, 'tmp', 'win*'));
		}
		for (const dir of dirs) {
			console.log(`fsAsync.rm('${dir}', { recursive: true, force: true })`);
			await fsAsync.rm(dir, { recursive: true, force: true });
		}

		// oclif pack:{os} -r <ROOT> --no-xz --targets <platform>
		await runOclifCommand(packCmd, packOpts);

		// The Windows installer is explicitly signed here (oclif doesn't do it).
		// The macOS installer is automatically signed by oclif (which runs the
		// `pkgbuild` tool), using the certificate name given in package.json
		// (`oclif.macos.sign` section).
		if (process.platform === 'win32') {
			await signWindowsInstaller();
			await uploadInstaller('win', packOpts);
		} else if (process.platform === 'darwin') {
			console.log('Notarizing package...');
			await notarizeMacInstaller(); // Notarize
			console.log('Package notarized.');
			await uploadInstaller('macos', packOpts);
		}

		await renameInstallers();

		if (
			process.env.AWS_ACCESS_KEY_ID &&
			process.env.AWS_SECRET_ACCESS_KEY &&
			process.env.REF_NAME
		) {
			console.log(`Promoting version ${version}`);
			const sha = await getSHA();

			const opts = [
				'--channel',
				process.env.REF_NAME,
				'-r',
				ROOT,
				'--sha',
				sha,
				'--version',
				packageJSON.version,
				'--macos',
				'--win',
				'--ignore-missing',
				'--indexes',
			];
			await runOclifCommand('promote', opts);
		}
		console.log(`oclif installer build completed`);
	}
}

/**
 * Wrapper around the npm `catch-uncommitted` package in order to run it
 * conditionally, only when:
 * - A CI env var is set (CI=true), and
 * - The OS is not Windows. (`catch-uncommitted` fails on Windows)
 */
export async function catchUncommitted(): Promise<void> {
	if (process.env.DEBUG) {
		console.error(`[debug] CI=${process.env.CI} platform=${process.platform}`);
	}
	if (
		process.env.CI &&
		['true', 'yes', '1'].includes(process.env.CI.toLowerCase()) &&
		process.platform !== 'win32'
	) {
		await whichSpawn('npx', [
			'catch-uncommitted',
			'--catch-no-git',
			'--skip-node-versionbot-changes',
			'--ignore-space-at-eol',
		]);
	}
}

export async function testShrinkwrap(): Promise<void> {
	if (process.env.DEBUG) {
		console.error(`[debug] platform=${process.platform}`);
	}
	if (process.platform !== 'win32') {
		await whichSpawn(path.resolve(__dirname, 'test-lock-deduplicated.sh'));
	}
	await Promise.resolve();
}
