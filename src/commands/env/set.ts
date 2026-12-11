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

import { Args, Command } from '@oclif/core';
import type * as BalenaSdk from 'balena-sdk';
import { ExpectedError } from '../../errors';
import * as cf from '../../utils/common-flags';
import { getBalenaSdk, stripIndent } from '../../utils/lazy';
import { applicationIdInfo } from '../../utils/messages';

interface FlagsDef {
	fleet?: string;
	device?: string; // device UUID
	quiet: boolean;
	service?: string; // service name
}

interface ArgsDef {
	name: string;
	value?: string;
}

export default class EnvSetCmd extends Command {
	public static description = stripIndent`
		Add or update env or config variable to fleets, devices or services.

		Add or update an environment or config variable to one or more fleets, devices or
		services, as selected by the respective command-line options. Either the
		--fleet or the --device option must be provided,  and either may be be
		used alongside the --service option to define a service-specific variable.
		(A service corresponds to a Docker image/container in a microservices fleet.)
		When the --service option is used in conjunction with the --device option,
		the service variable applies to the selected device only.  Otherwise, it
		applies to all devices of the selected fleet. If the --service option is
		omitted, the variable applies to all services.

		If VALUE is omitted, the CLI will attempt to use the value of the environment
		variable of same name in the CLI process' environment. In this case, a warning
		message will be printed. Use \`--quiet\` to suppress it.

		'BALENA_' or 'RESIN_' are reserved variable name prefixes used to identify
		"configuration variables". Configuration variables control balena platform
		features and are treated specially by balenaOS and the balena supervisor
		running on devices. They are also stored differently in the balenaCloud API
		database. Configuration variables cannot be set for specific services,
		therefore the --service option cannot be used when the variable name starts
		with a reserved prefix. When defining custom fleet variables, please avoid
		these reserved prefixes.

		${applicationIdInfo.split('\n').join('\n\t\t')}
	`;

	public static examples = [
		'$ balena env set TERM --fleet MyFleet',
		'$ balena env set EDITOR vim -f myorg/myfleet',
		'$ balena env set EDITOR vim --fleet MyFleet,MyFleet2',
		'$ balena env set EDITOR vim --fleet MyFleet --service MyService',
		'$ balena env set EDITOR vim --fleet MyFleet,MyFleet2 --service MyService,MyService2',
		'$ balena env set EDITOR vim --device 7cf02a6',
		'$ balena env set EDITOR vim --device 7cf02a6,d6f1433',
		'$ balena env set EDITOR vim --device 7cf02a6 --service MyService',
		'$ balena env set EDITOR vim --device 7cf02a6,d6f1433 --service MyService,MyService2',
	];

	public static args = {
		name: Args.string({
			required: true,
			description: 'environment or config variable name',
		}),
		value: Args.string({
			required: false,
			description:
				"variable value; if omitted, use value from this process' environment",
		}),
	};

	// Required for supporting empty string ('') `value` args.
	public static strict = false;

	public static flags = {
		fleet: cf.fleet({ exclusive: ['device'] }),
		device: cf.device({ exclusive: ['fleet'] }),
		quiet: cf.quiet(),
		service: cf.service(),
	};

	// @oclif/core (5.1.12) sets `this.argv` in the Command constructor and
	// its `_run()` awaits `init()` before `run()`, so argv can be rewritten
	// here and `this.parse()` in `run()` will see the rewritten argv.
	protected override async init(): Promise<void> {
		await super.init();
		this.argv = treatHyphenLeadingValueAsPositional(this.argv);
	}

	public async run() {
		const { args: params, flags: options } = await this.parse(EnvSetCmd);
		const cmd = this;

		if (!options.fleet && !options.device) {
			throw new ExpectedError(
				'Either the --fleet or the --device option must be specified',
			);
		}

		const { checkLoggedIn } = await import('../../utils/patterns');

		await checkLoggedIn();

		if (params.value == null) {
			params.value = process.env[params.name];

			if (params.value == null) {
				throw new ExpectedError(
					`Value not found for environment variable: ${params.name}`,
				);
			} else if (!options.quiet) {
				cmd.warn(
					`Using ${params.name}=${params.value} from CLI process environment`,
				);
			}
		}

		const balena = getBalenaSdk();
		const reservedPrefixes = await getReservedPrefixes(balena);
		const isConfigVar = reservedPrefixes.some((prefix) =>
			params.name.startsWith(prefix),
		);

		if (options.service) {
			if (isConfigVar) {
				throw new ExpectedError(stripIndent`
					Configuration variables prefixed with "${reservedPrefixes.join(
						'" or "',
					)}" cannot be set per service.
					Hint: remove the --service option or rename the variable.
				`);
			}
			await setServiceVars(balena, params, options);
			return;
		}

		const varType = isConfigVar ? 'configVar' : 'envVar';
		if (options.fleet) {
			for (const appSlug of await resolveFleetSlugs(balena, options.fleet)) {
				try {
					await balena.models.application[varType].set(
						appSlug,
						params.name,
						params.value,
					);
				} catch (err) {
					console.error(`${err.message}, fleet: ${appSlug}`);
					process.exitCode = 1;
				}
			}
		} else if (options.device) {
			const { resolveDeviceUuidsParam } = await import('../../utils/sdk');
			const fullDeviceUuids = await resolveDeviceUuidsParam(
				options.device.split(','),
			);
			for (const uuid of fullDeviceUuids) {
				try {
					await balena.models.device[varType].set(
						uuid,
						params.name,
						params.value,
					);
				} catch (err) {
					console.error(`${err.message}, device: ${uuid}`);
					process.exitCode = 1;
				}
			}
		}
	}
}

/**
 * How many argv tokens a known flag consumes (the flag token plus,
 * for string flags given in space-separated form, its value), or
 * `null` if `token` is not a known flag of this command. Handles the
 * long/short aliases of --fleet/-f, --device/-d, --quiet/-q,
 * --service/-s and the help flags --help/-h, in both space-separated
 * (`--device X`, `-d X`) and attached (`--device=X`, `-dX`, `-d=X`)
 * forms.
 *
 * Short tokens are classified as a cluster: boolean shorts `q`/`h`
 * are consumed one character at a time and the cluster continues
 * (`-qh`, `-qs`); a value short `f`/`d`/`s` ends the cluster -- if
 * it is the last character the next token is its value (`-qs`
 * consumes the following token as the --service value), otherwise
 * the rest of the token is its attached value (`-qdUUID`, `-dUUID`).
 * Consequently `-foo` is already resolved as the known flag `-f`
 * with attached value `oo`, so such tokens are never treated as a
 * hyphen-leading value (a known limitation; use `--` for a value
 * like `-foo`). A cluster containing any other character (e.g.
 * `-hello`, where `e` is unknown) is not a known flag.
 */
function knownFlagTokenCount(token: string): number | null {
	if (token.startsWith('--') && token.length > 2) {
		const eq = token.indexOf('=');
		const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
		if (['fleet', 'device', 'service'].includes(name)) {
			return eq === -1 ? 2 : 1;
		}
		if (['quiet', 'help'].includes(name)) {
			return 1;
		}
		return null;
	}
	if (token.startsWith('-') && !token.startsWith('--') && token.length > 1) {
		for (let idx = 1; idx < token.length; idx++) {
			const char = token[idx];
			if (char === 'q' || char === 'h') {
				continue;
			}
			if (char === 'f' || char === 'd' || char === 's') {
				return idx === token.length - 1 ? 2 : 1;
			}
			return null;
		}
		return 1;
	}
	return null;
}

/**
 * True if `token` attaches a `=value` to a boolean flag: a long
 * `--quiet=false` / `--help=x`, or a short/cluster token made only
 * of boolean shorts followed by `=`, e.g. `-q=false`, `-h=x`,
 * `-qh=x`. (A value flag such as `--service=main` or `-qs=main`,
 * whose pre-`=` part is not boolean-only, does not match.)
 */
function isBooleanFlagWithEquals(token: string): boolean {
	if (token.startsWith('--') && token.length > 2) {
		const eq = token.indexOf('=');
		if (eq === -1) {
			return false;
		}
		const name = token.slice(2, eq);
		return ['quiet', 'help'].includes(name);
	}
	if (token.startsWith('-') && !token.startsWith('--') && token.length > 1) {
		const eq = token.indexOf('=');
		if (eq <= 1) {
			return false;
		}
		return [...token.slice(1, eq)].every(
			(char) => char === 'q' || char === 'h',
		);
	}
	return false;
}

/**
 * The @oclif/core parser treats any hyphen-leading token it does not
 * recognise as a nonexistent flag, so a value such as `-hello` in
 * `env set TEST -hello --device UUID` fails with
 * `Nonexistent flag: -hello` before it can be taken as the VALUE arg.
 *
 * Only an unknown *single*-dash token found in value position (after
 * NAME, skipping over known flags and their values) is treated as
 * the value. Unknown double-dash tokens (e.g. a typo like `--quie`)
 * are deliberately NOT treated as values, so they keep producing
 * the usual `Nonexistent flag` error; a double-dash-leading value
 * such as `--hello` must be passed after an explicit `--` separator.
 * Known flags keep their flag meaning in value position, so e.g.
 * `--quiet` cannot be a bare value either -- use `--` for that.
 *
 * Rewriting: merely inserting `--` before the value would turn
 * trailing flags into positional args, and merely moving the value
 * to the end of argv would break positional order (a later bare
 * token such as EXTRA would be taken as the value). Instead, the
 * tokens after the value are split into flag groups (a known flag
 * plus its value token, when it takes one) and other tokens. The
 * rewritten argv is: the tokens before the value, then all flag
 * groups, then `--`, then the hyphen-leading value, then the other
 * tokens. If an unknown hyphen-leading token appears in the tokens
 * after the value, argv is left unchanged rather than silently
 * changing its meaning.
 *
 * Other cases where rewriting could change the meaning also leave
 * argv unchanged: a `--` token anywhere in the tokens after the
 * value (tokens after the user's own separator must not become
 * flags, nor be dropped); a value flag at the very end of argv
 * with no following token (e.g. a trailing `--service` -- the
 * inserted `--` must not be consumed as its value, so its usual
 * "expects a value" error is preserved); and a `=value` attached
 * to a boolean flag anywhere in argv (`--quiet=false`, `--help=x`,
 * `-q=false` -- @oclif/core may also turn such a value into a
 * positional arg, and reordering could shadow the real value).
 *
 * A `--` found before the value token is the user's own separator
 * and argv is left untouched. Normal values, empty-string values
 * and a missing value (env-var fallback in `run()`) are likewise
 * left untouched.
 */
function treatHyphenLeadingValueAsPositional(argv: string[]): string[] {
	// A `=value` on a boolean flag: leave argv alone (see above).
	if (argv.some(isBooleanFlagWithEquals)) {
		return argv;
	}
	let seenName = false;
	for (let i = 0; i < argv.length; ) {
		const token = argv[i];
		if (token === '--') {
			// User's own separator before the value: leave argv alone.
			return argv;
		}
		const flagTokenCount = knownFlagTokenCount(token);
		if (flagTokenCount != null) {
			i += flagTokenCount;
			continue;
		}
		if (token.startsWith('-') && token.length > 1) {
			if (!seenName || token.startsWith('--')) {
				// Unknown hyphen-leading token before NAME, or an unknown
				// double-dash token (only single-dash tokens may be
				// values): leave argv unchanged so the parser reports
				// it as before.
				return argv;
			}
			// A `--` in the tail, or a trailing value flag with no
			// following token, anywhere after the value: leave argv
			// unchanged (see above).
			if (argv.slice(i + 1).includes('--')) {
				return argv;
			}
			const flagTokens: string[] = [];
			const otherTokens: string[] = [];
			for (let j = i + 1; j < argv.length; j++) {
				const tailToken = argv[j];
				const tailFlagTokenCount = knownFlagTokenCount(tailToken);
				if (tailFlagTokenCount != null) {
					if (tailFlagTokenCount === 2) {
						if (j + 1 >= argv.length) {
							// Trailing `--service` (or `-f`/`-d`/`-s`
							// cluster) with no value: leave argv
							// unchanged so the inserted `--` is not
							// consumed as its value and the usual
							// "expects a value" error is preserved.
							return argv;
						}
						flagTokens.push(tailToken, argv[j + 1]);
						j++;
					} else {
						flagTokens.push(tailToken);
					}
					continue;
				}
				if (tailToken.startsWith('-') && tailToken.length > 1) {
					// Unknown hyphen-leading token in the tail: leave
					// argv unchanged.
					return argv;
				}
				otherTokens.push(tailToken);
			}
			return [...argv.slice(0, i), ...flagTokens, '--', token, ...otherTokens];
		}
		if (!seenName) {
			seenName = true;
			i++;
			continue;
		}
		// A normal (possibly empty-string) value: nothing to do.
		return argv;
	}
	return argv;
}

// TODO: Stop accepting application names in the next major
// and just drop this in favor of doing the .split(',') directly.
async function resolveFleetSlugs(
	balena: BalenaSdk.BalenaSDK,
	fleetOption: string,
) {
	const fleetSlugs: string[] = [];
	const { getFleetSlug } = await import('../../utils/sdk');
	for (const appNameOrSlug of fleetOption.split(',')) {
		try {
			fleetSlugs.push(await getFleetSlug(balena, appNameOrSlug));
		} catch (err) {
			console.error(`${err.message}, fleet: ${appNameOrSlug}`);
			process.exitCode = 1;
		}
	}
	return fleetSlugs;
}

/**
 * Add service variables for a device or fleet.
 */
async function setServiceVars(
	sdk: BalenaSdk.BalenaSDK,
	params: ArgsDef,
	options: FlagsDef,
) {
	if (options.fleet) {
		for (const appSlug of await resolveFleetSlugs(sdk, options.fleet)) {
			for (const service of options.service!.split(',')) {
				try {
					const serviceId = await getServiceIdForApp(sdk, appSlug, service);
					await sdk.models.service.var.set(
						serviceId,
						params.name,
						params.value!,
					);
				} catch (err) {
					console.error(`${err.message}, fleet: ${appSlug}`);
					process.exitCode = 1;
				}
			}
		}
	} else if (options.device) {
		const { getDeviceAndAppFromUUID } = await import('../../utils/cloud');
		for (const uuid of options.device.split(',')) {
			let device;
			let app;
			try {
				[device, app] = await getDeviceAndAppFromUUID(uuid);
			} catch (err) {
				console.error(`${err.message}, device: ${uuid}`);
				process.exitCode = 1;
				continue;
			}

			for (const service of options.service!.split(',')) {
				try {
					const serviceId = await getServiceIdForApp(sdk, app.slug, service);
					await sdk.models.device.serviceVar.set(
						device.id,
						serviceId,
						params.name,
						params.value!,
					);
				} catch (err) {
					console.error(`${err.message}, service: ${service}`);
					process.exitCode = 1;
				}
			}
		}
	}
}

/**
 * Return a sevice ID for the given app name and service name.
 */
async function getServiceIdForApp(
	sdk: BalenaSdk.BalenaSDK,
	appSlug: string,
	serviceName: string,
): Promise<number> {
	let serviceId: number | undefined;
	const services = await sdk.models.service.getAllByApplication(appSlug, {
		$select: 'id',
		$filter: { service_name: serviceName },
	});
	if (services.length > 0) {
		serviceId = services[0].id;
	}
	if (serviceId === undefined) {
		throw new ExpectedError(
			`Cannot find service ${serviceName} for fleet ${appSlug}`,
		);
	}
	return serviceId;
}

/**
 * Return an array of variable name prefixes like: [ 'RESIN_', 'BALENA_' ].
 * These prefixes can be used to identify "configuration variables".
 */
async function getReservedPrefixes(
	balena: BalenaSdk.BalenaSDK,
): Promise<string[]> {
	const settings = await balena.settings.getAll();
	const response = await balena.request.send({
		baseUrl: settings.apiUrl,
		url: '/config/vars',
	});

	return response.body.reservedNamespaces;
}
