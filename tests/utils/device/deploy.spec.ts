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

import { ExpectedError } from '../../../src/errors';
import { environmentFromInput } from '../../../src/utils/device/deploy';
import Logger = require('../../../src/utils/logger');

describe('environmentFromInput() function', function () {
	const dsn = 'postgres://user:pass@host/db?sslmode=disable';
	const parse = (...envs: string[]) =>
		environmentFromInput(envs, ['main', 'db'], Logger.getLogger());

	const allServices: Array<[string, string, string]> = [
		['A=b', 'A', 'b'],
		['A=', 'A', ''],
		['A=b:c', 'A', 'b:c'],
		['A=b=c', 'A', 'b=c'],
		[`DSN=${dsn}`, 'DSN', dsn],
		['A=main:b=c', 'A', 'main:b=c'],
		// unknown service names are treated as part of the variable name
		['unknown:A=b', 'unknown:A', 'b'],
		[`unknown:DSN=${dsn}`, 'unknown:DSN', dsn],
	];
	for (const [input, name, value] of allServices) {
		it(`should apply "${input}" to all services`, () => {
			expect(parse(input)).to.deep.equal({
				main: { [name]: value },
				db: { [name]: value },
			});
		});
	}

	it('should apply variables prefixed with a service name to that service only', () => {
		expect(parse('db:A=b', `main:DSN=${dsn}`)).to.deep.equal({
			main: { DSN: dsn },
			db: { A: 'b' },
		});
	});

	it('should reject input without an equals sign', () => {
		expect(() => parse('main:A')).to.throw(
			ExpectedError,
			'Unable to parse environment variable: main:A',
		);
	});
});
