/**
 * @license
 * Copyright 2026 Balena Ltd.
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

import { Command, Flags } from '@oclif/core';
import * as ca from '../../../utils/common-args';
import { lowercaseIfSlug } from '../../../utils/normalization';
import { getBalenaSdk, stripIndent } from '../../../utils/lazy';
import { applicationIdInfo } from '../../../utils/messages';

export default class FleetProfileDeactivateCmd extends Command {
	public static description = stripIndent`
		Deactivate OS profiles for a fleet.

		Deactivate one or more OS profiles (by name), as provided by an OS (host)
		application, for the devices of a fleet operated by that OS application.
		Profiles that are already inactive are left untouched. Devices with a
		profile override (see \`device profile\`) are not affected. Note that
		devices may reboot to apply profile changes.

		The OS application (\`--app\`) can be omitted for fleets whose devices are all
		operated by the same OS application. Otherwise, you are prompted to select one
		or all of the OS applications operating the devices of the fleet.

		Available profiles, and the OS applications providing them, can be listed
		with the \`fleet profile list\` command.

		${applicationIdInfo.split('\n').join('\n\t\t')}
	`;

	public static examples = [
		'$ balena fleet profile deactivate myorg/myfleet profilename',
		'$ balena fleet profile deactivate myorg/myfleet profilename --app balena_os/raspberrypi5',
		'$ balena fleet profile deactivate myorg/myfleet profilename1,profilename2 --app balena_os/raspberrypi5',
	];

	public static args = {
		fleet: ca.fleetRequired,
		profiles: ca.profileNamesRequired,
	};

	public static flags = {
		app: Flags.string({
			description:
				'OS (host) application slug, eg balena_os/raspberrypi5, prompted for when omitted and the devices of the fleet are operated by more than one OS application',
			parse: lowercaseIfSlug,
		}),
	};

	public static authenticated = true;

	public async run() {
		const { args: params, flags: options } = await this.parse(
			FleetProfileDeactivateCmd,
		);

		const balena = getBalenaSdk();
		const { getApplication } = await import('../../../utils/sdk');
		const { runConcurrently } = await import('../../../utils/helpers');
		const { selectHostApplications } = await import('../../../utils/patterns');

		const fleet = await getApplication(balena, params.fleet, {
			$select: ['id', 'slug'],
		});
		const hostApps = await selectHostApplications(fleet, options.app);
		await runConcurrently(
			hostApps.flatMap((slug) =>
				params.profiles.map((name) => ({
					context: `OS application: ${slug}, profile: ${name}`,
					run: async () => {
						await balena.models.application.profile.deactivate(
							fleet.id,
							name,
							slug,
						);
						return `Profile '${name}' of ${slug} deactivated for fleet ${fleet.slug}`;
					},
				})),
			),
		);
	}
}
