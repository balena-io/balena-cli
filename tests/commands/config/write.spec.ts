/**
 * @license
 * Copyright 2021 Balena Ltd.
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

import { expect } from 'chai';
import * as sinon from 'sinon';

import ConfigWriteCmd from '../../../build/commands/config/write';
import * as umountUtils from '../../../build/utils/umount';

// "itSS" means "it() Skip Standalone"
const itSS = process.env.BALENA_CLI_TEST_TYPE === 'standalone' ? it.skip : it;

describe('balena config write', function () {
	afterEach(() => {
		sinon.restore();
	});

	itSS('updateConfigJson should match expected output', async () => {
		const testVector: Array<[object, string, any, object]> = [
			[{}, 'a.b', 'c', { a: { b: 'c' } }],
			[{}, 'a.1', true, { a: { '1': true } }],
			[{}, 'a.true', 1, { a: { true: 1 } }],
			[{}, 'a.1', 1.1, { a: { '1': 1.1 } }],
			[{ a: 'b' }, 'a', 2, { a: 2 }],
			[{ a: ['b'] }, 'a', 2, { a: 2 }],
			[{ a: ['b'] }, 'a.1', 'c', { a: ['b', 'c'] }],
			// eslint-disable-next-line no-sparse-arrays
			[{ a: ['b'] }, 'a.2', 'c', { a: ['b', , 'c'] }],
			[{ a: { '1': 'b' } }, 'a.1', 'c', { a: { '1': 'c' } }],
			[{ a: { '1': 'b' } }, 'a.2', 'c', { a: { '1': 'b', '2': 'c' } }],
			[{}, 'os.sshKeys', ['myKey'], { os: { sshKeys: ['myKey'] } }],
			[
				{},
				'custom.nested',
				{ enabled: true, retries: 3 },
				{ custom: { nested: { enabled: true, retries: 3 } } },
			],
			[{}, 'persistentLogging', false, { persistentLogging: false }],
			[{}, 'nullableField', null, { nullableField: null }],
			// fix: https://forums.balena.io/t/programatically-github-actions-add-udev-rule-to-config-file/337399
			[
				{ a: 'b' },
				'os.udevRules.101',
				'ACTION=="add", SUBSYSTEMS=="usb", RUN+="/usr/sbin/nvpmodel -m 0"',
				{
					a: 'b',
					os: {
						udevRules: {
							'101':
								'ACTION=="add", SUBSYSTEMS=="usb", RUN+="/usr/sbin/nvpmodel -m 0"',
						},
					},
				},
			],
			[
				{ os: { udevRules: { '101': 'foo' } } },
				'os.udevRules.101',
				'bar',
				{ os: { udevRules: { '101': 'bar' } } },
			],
			[
				{ os: { udevRules: { '101': 'foo' } } },
				'os.udevRules.102',
				'bar',
				{ os: { udevRules: { '101': 'foo', '102': 'bar' } } },
			],
		];
		for (const [configJson, key, value, expected] of testVector) {
			await ConfigWriteCmd.updateConfigJson(configJson, key, value);
			expect(configJson).to.deep.equal(expected);
		}
	});

	itSS('writes literal string values by default without --json', async () => {
		const config = await import('balena-config-json');
		const initialConfig: Record<string, unknown> = {};
		sinon.stub(umountUtils, 'safeUmount').resolves();
		sinon.stub(umountUtils, 'denyMount').callsFake(async (_target, handler) => {
			await handler();
		});
		sinon.stub(config, 'read').resolves(initialConfig);
		const writeStub = sinon.stub(config, 'write').resolves();
		sinon.stub(console, 'info');

		await ConfigWriteCmd.run([
			'--drive',
			'balena.img',
			'os.sshKeys',
			'["myKey"]',
		]);

		expect(writeStub.calledOnce).to.equal(true);
		expect(writeStub.firstCall.args[2]).to.deep.equal({
			os: { sshKeys: '["myKey"]' },
		});
	});

	itSS(
		'parses JSON values (arrays, objects, booleans, numbers, null) when --json is set',
		async () => {
			const config = await import('balena-config-json');
			const cases: Array<[string, string, unknown]> = [
				['os.sshKeys', '["myKey", "secondKey"]', ['myKey', 'secondKey']],
				['os.network.connectivity.interval', '300', 300],
				['persistentLogging', 'true', true],
				['disabledFlag', 'false', false],
				['nullableValue', 'null', null],
				[
					'custom.meta',
					'{"role":"edge","count":2}',
					{ role: 'edge', count: 2 },
				],
				['quotedString', '"hello"', 'hello'],
			];

			sinon.stub(umountUtils, 'safeUmount').resolves();
			sinon
				.stub(umountUtils, 'denyMount')
				.callsFake(async (_target, handler) => {
					await handler();
				});
			sinon.stub(console, 'info');

			for (const [key, rawValue, expectedValue] of cases) {
				const configJson: Record<string, unknown> = {};
				const readStub = sinon.stub(config, 'read').resolves(configJson);
				const writeStub = sinon.stub(config, 'write').resolves();

				await ConfigWriteCmd.run([
					'--drive',
					'balena.img',
					'--json',
					key,
					rawValue,
				]);

				const expectedConfig: Record<string, unknown> = {};
				await ConfigWriteCmd.updateConfigJson(
					expectedConfig,
					key,
					expectedValue,
				);
				expect(writeStub.calledOnce).to.equal(true);
				expect(writeStub.firstCall.args[2]).to.deep.equal(expectedConfig);

				readStub.restore();
				writeStub.restore();
			}
		},
	);

	itSS(
		'fails with ExpectedError before touching the drive when --json receives invalid JSON',
		async () => {
			const config = await import('balena-config-json');
			const umountStub = sinon.stub(umountUtils, 'safeUmount').resolves();
			const readStub = sinon.stub(config, 'read').resolves({});

			let caught: any;
			try {
				await ConfigWriteCmd.run([
					'--drive',
					'balena.img',
					'--json',
					'os.sshKeys',
					'{invalid-json',
				]);
			} catch (err) {
				caught = err;
			}

			expect(caught).to.be.an('error');
			expect(caught.name).to.equal('ExpectedError');
			expect(caught.message).to.include('Invalid JSON value');
			expect(umountStub.called).to.equal(false);
			expect(readStub.called).to.equal(false);
		},
	);
});
