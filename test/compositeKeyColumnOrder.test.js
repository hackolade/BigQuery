const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
	getModifyPkConstraintsScriptDtos,
} = require('../forward_engineering/alterScript/alterScriptHelpers/entityHelpers/primaryKeyHelper');

const ddlFeUtils = {
	assignTemplates: (template, data) => template.replaceAll(/\$\{(\w+)\}/gu, (_match, key) => data[key] ?? ''),
	general: {
		checkAllKeysDeactivated: keys => keys.length > 0 && keys.every(key => key.isActivated === false),
		commentIfDeactivated: (statement, { isActivated }) => (isActivated ? statement : `-- ${statement}`),
		tab: text => text,
	},
};
const app = { require: () => ddlFeUtils };

const properties = {
	a: { GUID: 'guid-a', isActivated: true },
	b: { GUID: 'guid-b', isActivated: true },
	c: { GUID: 'guid-c', isActivated: true },
	d: { GUID: 'guid-d', isActivated: true },
};

describe('Composite primary key in ALTER scripts', () => {
	it('lists the key columns in key order, not table order', () => {
		const collection = {
			role: {
				isActivated: true,
				properties,
				compMod: {
					primaryKey: {
						old: [],
						new: [{ compositePrimaryKey: [{ keyId: 'guid-c' }, { keyId: 'guid-a' }, { keyId: 'guid-x' }] }],
					},
				},
			},
		};

		const [script] = getModifyPkConstraintsScriptDtos({ app, collection, tableData: { name: '`t`' } });

		assert.strictEqual(script, 'ALTER TABLE `t`\nADD PRIMARY KEY (`c`, `a`) NOT ENFORCED;');
	});
});
