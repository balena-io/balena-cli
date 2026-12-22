/**
 * @license
 * Copyright 2019-2020 Balena Ltd.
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

import { runCommand } from '../../helpers';
import { MockHttpServer } from '../../mockserver';

describe('balena env set', function () {
	let api: MockHttpServer['api'];
	let server: MockHttpServer;

	const fullUUID = 'f63fd7d7812c34c4c14ae023fdff05f5';

	before(async () => {
		server = new MockHttpServer();
		api = server.api;
		await server.start();
		await api.expectGetWhoAmI({ optional: true, persist: true });
	});

	after(async () => {
		await server.stop();
	});

	afterEach(async () => {
		await server.assertAllCalled();
	});

	const mockServiceVarSet = async () => {
		// optional: the SDK may serve the device from cache across tests
		// in the same process, in which case no GET /device is made.
		await api.expectGetDevice({ fullUUID, optional: true });
		await api.expectGetConfigVars({ optional: true });
		await api.expectGetServiceFromApp({ serviceName: 'main' });
		// `device.serviceVar.set` first looks up the service install, then
		// upserts the service variable: the installed SDK's pine `upsert`
		// POSTs directly (no GET lookup of the variable first), falling
		// back to a PATCH only on a unique-key conflict.
		await server.mockttp
			.forGet(/^\/v\d+\/service_install($|\?)/)
			.thenReply(200, JSON.stringify({ d: [{ id: 210110 }] }), {
				'Content-Type': 'application/json',
			});
		return server.mockttp
			.forPost(/^\/v\d+\/device_service_environment_variable($|\?)/)
			.thenReply(200, 'OK');
	};

	const getPostedBody = async (
		endpoint: Awaited<ReturnType<typeof mockServiceVarSet>>,
	) => {
		const [req] = await endpoint.getSeenRequests();
		return (await req.body.getJson()) as Record<string, unknown>;
	};

	it('should successfully add an environment variable', async () => {
		await api.expectGetDevice({ fullUUID });
		await api.expectGetConfigVars({ optional: true });
		await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		const { out, err } = await runCommand(`env set TEST 1 -d ${fullUUID}`);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
	});

	it('should reject adding an environment variable w/o specifying a value when the process environment does not have an env var with the same name defined', async () => {
		// make sure that that there is no such env var defined atm
		delete process.env.TEST_ENV_VAR_ADD_NO_VALUE_REJECTED;

		const { out, err } = await runCommand(
			`env set TEST_ENV_VAR_ADD_NO_VALUE_REJECTED -d ${fullUUID}`,
		);

		expect(out.join('')).to.equal('');
		// Depending the context that the test was running , this was emiting either 1 or 2 '\n'
		expect(err.join('')).to.be.oneOf([
			'Value not found for environment variable: TEST_ENV_VAR_ADD_NO_VALUE_REJECTED\n',
			'Value not found for environment variable: TEST_ENV_VAR_ADD_NO_VALUE_REJECTED\n\n',
		]);
	});

	it('should successfully add an environment variable w/o specifying a value when the process environment has an env var with the same name defined', async () => {
		await api.expectGetDevice({ fullUUID });
		await api.expectGetConfigVars({ optional: true });
		await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		process.env.TEST_ENV_VAR_ADD_NO_VALUE = '4';

		const { out, err } = await runCommand(
			`env set TEST_ENV_VAR_ADD_NO_VALUE -d ${fullUUID}`,
		);

		delete process.env.TEST_ENV_VAR_ADD_NO_VALUE;

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.be.oneOf([
			' ›   Warning: Using TEST_ENV_VAR_ADD_NO_VALUE=4 from CLI process environment\n',
			// emitted when running on the windows instance
			' »   Warning: Using TEST_ENV_VAR_ADD_NO_VALUE=4 from CLI process environment\n',
		]);
	});

	it('should successfully add an environment variable with a hyphen-leading value', async () => {
		await api.expectGetDevice({ fullUUID });
		await api.expectGetConfigVars({ optional: true });
		const post = await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		const { out, err } = await runCommand(
			`env set TEST_HYPHEN_VALUE -hello -d ${fullUUID}`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_HYPHEN_VALUE');
		expect(body.value).to.equal('-hello');
	});

	it('should successfully add a service environment variable with a hyphen-leading value', async () => {
		const post = await mockServiceVarSet();

		const { out, err } = await runCommand(
			`env set TEST_HYPHEN_SERVICE_VALUE -hello -d ${fullUUID} --service main`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_HYPHEN_SERVICE_VALUE');
		expect(body.value).to.equal('-hello');
		expect(body.service_install).to.equal(210110);
	});

	it('should add a service environment variable given a -qs cluster after the value', async () => {
		const post = await mockServiceVarSet();

		const { out, err } = await runCommand(
			`env set TEST_QS_CLUSTER 123 --device ${fullUUID} -qs main`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_QS_CLUSTER');
		expect(body.value).to.equal('123');
		expect(body.service_install).to.equal(210110);
	});

	it('should add a service environment variable given a -qs cluster before the value', async () => {
		const post = await mockServiceVarSet();

		const { out, err } = await runCommand(
			`env set TEST_QS_BEFORE_VALUE --device ${fullUUID} -qs main 123`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_QS_BEFORE_VALUE');
		expect(body.value).to.equal('123');
		expect(body.service_install).to.equal(210110);
	});

	it('should keep a hyphen-leading value when a bare token follows the flags', async () => {
		// optional: the SDK may serve the device from cache across tests
		// in the same process, in which case no GET /device is made.
		await api.expectGetDevice({ fullUUID, optional: true });
		await api.expectGetConfigVars({ optional: true });
		const post = await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		const { out, err } = await runCommand(
			`env set TEST_HYPHEN_TAIL -1 --device ${fullUUID} EXTRA`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_HYPHEN_TAIL');
		expect(body.value).to.equal('-1');
	});

	it('should reject an unknown double-dash flag in value position', async () => {
		// The parser error is "unexpected", so the CLI would call
		// process.exit() and kill the test process: stub it out.
		const exitStub = sinon.stub(process, 'exit');
		try {
			const { out, err } = await runCommand(
				`env set TEST_DOUBLE_DASH --quie --device ${fullUUID}`,
			);

			expect(out.join('')).to.equal('');
			expect(err.join('')).to.contain('Nonexistent flag');
			expect(err.join('')).to.contain('--quie');
		} finally {
			exitStub.restore();
		}
	});

	it('should leave argv unchanged when a -- separator follows the hyphen-leading value', async () => {
		// Tokens after the user's `--` must stay positional: `--service
		// main` must not turn into flags, so this sets a device (not
		// service) variable. A rewrite that dropped the `--` would
		// call the unmocked service endpoints and fail here.
		// optional: the SDK may serve the device from cache across tests
		// in the same process, in which case no GET /device is made.
		await api.expectGetDevice({ fullUUID, optional: true });
		await api.expectGetConfigVars({ optional: true });
		const post = await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		const { out, err } = await runCommand(
			`env set TEST_HYPHEN_SEPARATOR -1 --device ${fullUUID} -- --service main`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
		const body = await getPostedBody(post);
		expect(body.name).to.equal('TEST_HYPHEN_SEPARATOR');
		expect(body.value).to.equal('-1');
	});

	it('should preserve the expects-a-value error for a trailing value flag after a hyphen-leading value', async () => {
		// The parser error is "unexpected", so the CLI would call
		// process.exit() and kill the test process: stub it out.
		// If argv were rewritten, the inserted `--` could be consumed
		// as the --service value instead of erroring.
		const exitStub = sinon.stub(process, 'exit');
		try {
			const { out, err } = await runCommand(
				`env set TEST_HYPHEN_TRAILING_FLAG -hello --device ${fullUUID} --service`,
			);

			expect(out.join('')).to.equal('');
			expect(err.join('')).to.contain('Flag --service expects a value');
		} finally {
			exitStub.restore();
		}
	});

	it('should leave argv unchanged when a boolean flag is given an =value after a hyphen-leading value', async () => {
		// `--quiet=false` must not be reordered next to the inserted
		// `--`: @oclif/core turns `false` into an extra positional
		// arg, which could shadow the real value. Unchanged argv
		// keeps the original `Nonexistent flag: -hello` error.
		const exitStub = sinon.stub(process, 'exit');
		try {
			const { out, err } = await runCommand(
				`env set TEST_BOOLEAN_EQUALS -hello --device ${fullUUID} --quiet=false`,
			);

			expect(out.join('')).to.equal('');
			expect(err.join('')).to.contain('Nonexistent flag');
			expect(err.join('')).to.contain('-hello');
		} finally {
			exitStub.restore();
		}
	});

	it('should successfully add an environment variable w/ empty string as a value', async () => {
		// optional: the SDK may serve the device from cache across tests
		// in the same process, in which case no GET /device is made.
		await api.expectGetDevice({ fullUUID, optional: true });
		await api.expectGetConfigVars({ optional: true });
		await server.mockttp
			.forPost(/^\/v\d+\/device_environment_variable($|\?)/)
			.thenReply(200, 'OK');

		const { out, err } = await runCommand(
			`env set TEST_EMPTY_STRING '' -d ${fullUUID}`,
		);

		expect(out.join('')).to.equal('');
		expect(err.join('')).to.equal('');
	});
});
