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

import { expect } from 'chai';
import got from 'got';
import * as sinon from 'sinon';
import { uploadLogs } from '../../build/utils/deploy-legacy';

describe('deploy-legacy uploadLogs()', () => {
	let postStub: sinon.SinonStub;

	beforeEach(() => {
		postStub = sinon.stub(got, 'post').resolves({ statusCode: 200 } as any);
	});

	afterEach(() => {
		postStub.restore();
	});

	it('should send the logs as a JSON-serialised Buffer', async () => {
		const logs = 'hi ✓';
		await uploadLogs(logs, 'token', 'balena-cloud.com', 123, 'user', 'app');

		expect(postStub.calledOnce).to.be.true;
		const [url, options] = postStub.firstCall.args;
		expect(url).to.equal(
			'https://builder.balena-cloud.com/v1/pushLogs?owner=user&app=app&buildId=123',
		);
		expect(options).to.not.have.property('body');
		expect(Buffer.isBuffer(options.json)).to.be.true;
		expect(JSON.stringify(options.json)).to.equal(
			'{"type":"Buffer","data":[104,105,32,226,156,147]}',
		);
		expect(options.headers.Authorization).to.equal('Bearer token');
	});
});
