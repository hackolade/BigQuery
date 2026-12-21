/**
 * @typedef {import('../types').ColumnDefinition} ColumnDefinition
 * @typedef {import('../types').JsonSchema} JsonSchema
 */

const { isBoolean, trim } = require('lodash');
const { DATA_TYPE_MODE } = require('./constants');
const { getDataGovernanceTagClause, getResourceTagsOption, withoutDataGovernanceTag } = require('./tagsHelper');

const escapeQuotes = (str = '') => {
	return str.replace(/(")/gi, '\\$1').replace(/\n/gi, '\\n');
};

const omitRepeatedMode = jsonSchema =>
	Object.fromEntries(Object.entries(jsonSchema).filter(([key]) => key !== 'dataTypeMode'));

const getColumnOptions = ({ description, jsonSchema }) => {
	const columnOptions = [];

	if (description) {
		columnOptions.push(`description="${escapeQuotes(description)}"`);
	}

	const dataGovernanceTag = getDataGovernanceTagClause(jsonSchema);

	if (dataGovernanceTag) {
		columnOptions.push(dataGovernanceTag);
	}

	if (columnOptions.length === 0) {
		return '';
	}

	return ` OPTIONS( ${columnOptions.join(', ')} )`;
};

const wrapByBackticks = (str = '') => {
	return `\`${str}\``;
};

const getDefault = defaultValue => {
	if (isBoolean(defaultValue)) {
		return defaultValue;
	} else if (defaultValue === null) {
		return 'NULL';
	} else {
		return defaultValue;
	}
};

const getPartitioningByIngestionTime = partitioningType => {
	if (!partitioningType) {
		return '_PARTITIONDATE';
	}

	const type =
		{
			'By day': 'DAY',
			'By hour': 'HOUR',
			'By month': 'MONTH',
			'By year': 'YEAR',
		}[partitioningType] || 'DAY';

	return `TIMESTAMP_TRUNC(_PARTITIONTIME, ${type})`;
};

const getPartitioningByIntegerRange = (rangeOptions = {}) => {
	const name = rangeOptions.rangePartitionKey?.[0]?.name;
	const start = Number(rangeOptions.rangeStart);
	const end = Number(rangeOptions.rangeEnd);
	const interval = Number(rangeOptions.rangeinterval);

	if (!name) {
		return '';
	}

	return `RANGE_BUCKET(${name}, GENERATE_ARRAY(${start}, ${end}${isNaN(interval) ? '' : `, ${interval}`}))`;
};

const getPartitioningByTimeUnitColumn = ({ partitionTimeColumn, properties }) => {
	if (properties?.[partitionTimeColumn]?.type === 'date') {
		return wrapByBackticks(partitionTimeColumn);
	}

	return `DATE(${wrapByBackticks(partitionTimeColumn)})`;
};

const isActivatedPartition = ({ partitioning, timeUnitPartitionKey, rangeOptions }) => {
	if (partitioning === 'By time-unit column') {
		return timeUnitPartitionKey?.[0]?.isActivated;
	}

	if (partitioning === 'By integer-range') {
		return rangeOptions?.[0]?.rangePartitionKey?.[0]?.isActivated;
	}

	return true;
};

const getTablePartitioning = ({ partitioning, partitioningType, timeUnitPartitionKey, rangeOptions, properties }) => {
	const partitionTimeColumn = timeUnitPartitionKey?.[0]?.name;

	if (partitioning === 'No partitioning') {
		return '';
	}

	if (partitioning === 'By ingestion time') {
		return 'PARTITION BY ' + getPartitioningByIngestionTime(partitioningType);
	}

	if (partitioning === 'By time-unit column' && partitionTimeColumn) {
		return 'PARTITION BY ' + getPartitioningByTimeUnitColumn({ partitionTimeColumn, properties });
	}

	if (partitioning === 'By integer-range') {
		const partitionByIntegerRanger = getPartitioningByIntegerRange(rangeOptions?.[0]);

		if (!partitionByIntegerRanger) {
			return '';
		}

		return 'PARTITION BY ' + partitionByIntegerRanger;
	}

	return '';
};

const getClusteringKey = (clusteringKey, isParentActivated) => {
	if (!Array.isArray(clusteringKey) || clusteringKey.length === 0) {
		return '';
	}

	const activated = clusteringKey
		.filter(key => key.isActivated)
		.map(key => wrapByBackticks(key.name))
		.join(', ');
	const deActivated = clusteringKey
		.filter(key => !key.isActivated)
		.map(key => wrapByBackticks(key.name))
		.join(', ');

	if (!isParentActivated) {
		return '\nCLUSTER BY ' + clusteringKey.map(key => wrapByBackticks(key.name)).join(', ');
	}

	if (activated.length === 0) {
		return '\n-- CLUSTER BY ' + deActivated;
	}

	if (deActivated.length === 0) {
		return '\nCLUSTER BY ' + activated;
	}

	return '\nCLUSTER BY ' + activated + ' /*' + deActivated + '*/';
};

const getTableOptions =
	(tab, getLabels) =>
	({
		expiration,
		partitioningFilterRequired,
		customerEncryptionKey,
		description,
		labels,
		tags,
		friendlyName,
		externalTableOptions,
	}) => {
		const options = [];

		if (friendlyName) {
			options.push(`friendly_name="${friendlyName}"`);
		}

		if (description) {
			options.push(`description="${escapeQuotes(description)}"`);
		}

		if (expiration) {
			options.push(`expiration_timestamp=TIMESTAMP "${getTimestamp(expiration)}"`);
		}

		if (partitioningFilterRequired) {
			options.push(`require_partition_filter=true`);
		}

		if (customerEncryptionKey) {
			options.push(`kms_key_name="${customerEncryptionKey}"`);
		}

		if (Array.isArray(labels) && labels.length) {
			options.push(`labels=[\n${tab(getLabels(labels))}\n]`);
		}

		const resourceTagsOption = getResourceTagsOption({ tags, tab });

		if (resourceTagsOption) {
			options.push(resourceTagsOption);
		}

		if (externalTableOptions) {
			const stringValues = [
				'format',
				'bigtableUri',
				'quote',
				'null_marker',
				'field_delimiter',
				'encoding',
				'compression',
				'sheet_range',
				'reference_file_schema_uri',
				'hive_partition_uri_prefix',
				'projection_fields',
				'json_extension',
			];
			Object.entries(externalTableOptions).forEach(([key, value]) => {
				if (stringValues.includes(key)) {
					value = `"${escapeQuotes(value)}"`;
				}
				if (typeof value === 'boolean') {
					value = value === true ? 'true' : 'false';
				}
				if (Array.isArray(value)) {
					value = '[\n' + value.map(v => tab(`"${v}"`)).join(',\n') + '\n]';
				}
				options.push(`${key}=${value}`);
			});
		}

		if (!options.length) {
			return '';
		}

		return `\nOPTIONS (\n${tab(options.join(',\n'))}\n)`;
	};

const getTimestamp = unixTs => {
	const fill = n => (n + '').padStart(2, '0');

	const date = new Date(Number(unixTs));

	const day = fill(date.getUTCDate());
	const month = fill(date.getUTCMonth() + 1);
	const year = date.getUTCFullYear();
	const hours = fill(date.getUTCHours());
	const minutes = fill(date.getUTCMinutes());
	const seconds = fill(date.getUTCSeconds());

	return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} UTC`;
};

const convertItemsToType = deps => items => {
	if (!Array.isArray(items)) {
		items = [items];
	}

	return items.map(item => {
		return getColumnSchema(deps)(
			{
				type: item.type,
				description: item.description,
				dataTypeMode: item.dataTypeMode,
				jsonSchema: item,
			},
			true,
		);
	});
};

const convertPropertiesToType = deps => properties => {
	return Object.keys(properties).map(name => {
		const item = properties[name];

		return getColumnSchema(deps)({
			name,
			type: item.type,
			description: item.description,
			dataTypeMode: item.dataTypeMode,
			jsonSchema: item,
		});
	});
};

const addParameters = (type, jsonSchema) => {
	const params = [];

	if (['bignumeric', 'numeric'].includes((type || '').toLowerCase())) {
		if (jsonSchema.precision) {
			params.push(jsonSchema.precision);
		}

		if (jsonSchema.scale) {
			params.push(jsonSchema.scale);
		}
	}

	if (['string', 'bytes'].includes((type || '').toLowerCase())) {
		if (jsonSchema.length) {
			params.push(jsonSchema.length);
		}
	}

	if (params.length) {
		return `(${params.join(', ')})`;
	}

	return '';
};

const getColumnSchema =
	deps =>
	({ type, description, dataTypeMode, name, jsonSchema }, isArrayItem) => {
		const { assignTemplates, tab, templates } = deps;
		let dataType = type;
		let primaryKey = jsonSchema.primaryKey && !jsonSchema.compositePrimaryKey ? ' PRIMARY KEY NOT ENFORCED' : '';
		let options = '';
		let notNull = '';

		if (type === 'array') {
			const items = [jsonSchema.items].flat().map(item => withoutDataGovernanceTag(item));

			dataType = ` ARRAY<\n${tab(convertItemsToType(deps)(items).join(',\n'))}\n>`;
		} else if (dataTypeMode === DATA_TYPE_MODE.repeated) {
			dataType = getColumnSchema(deps)({
				type: 'array',
				description,
				jsonSchema: {
					items: [withoutDataGovernanceTag(omitRepeatedMode(jsonSchema))],
				},
			});
		} else if (type === 'struct') {
			dataType = ` STRUCT<\n${tab(convertPropertiesToType(deps)(jsonSchema.properties || {}).join(',\n'))}\n>`;
		} else {
			dataType = (' ' + type).toUpperCase() + addParameters(type, jsonSchema);
		}

		options = getColumnOptions({ description, jsonSchema });

		if (dataTypeMode === DATA_TYPE_MODE.required && !isArrayItem) {
			notNull = ' NOT NULL';
		}

		return assignTemplates(templates.columnDefinition, {
			name: name && wrapByBackticks(name),
			type: dataType,
			primaryKey,
			notNull,
			options,
			default: jsonSchema.default !== undefined ? ` DEFAULT ${getDefault(jsonSchema.default)}` : '',
		});
	};

/**
 * @param {{ type: string; columnDefinition: ColumnDefinition }}
 * @returns {string}
 */
const decorateType = ({ type, columnDefinition }) => {
	const deps = { assignTemplates: (__, { name = '', type }) => name + type, tab: value => value, templates: {} };
	const fullDataType = getColumnSchema(deps)({
		name: '',
		type,
		dataTypeMode: columnDefinition.dataTypeMode,
		jsonSchema: withoutDataGovernanceTag(columnDefinition),
	});
	const dataType = fullDataType.trim();
	const isComplexType = /^(array|struct)/i.test(dataType);

	return isComplexType ? dataType.replace(/<[\s\S]+>$/, '<>') : dataType;
};

const NO_TABLE_KEY = '__NO_TABLE__';

const getFromStatement = ({ projectId, datasetName, tableName }) => {
	if (tableName === NO_TABLE_KEY) {
		return 'FROM (SELECT 1)';
	}

	return `FROM ${getFullName(projectId, datasetName, tableName)}`;
};

const generateViewSelectStatement =
	isActivated =>
	({ columns, projectId, datasetName, tab }) => {
		const allColumnNames = new Set();
		const deactivatedColumnNames = new Set();
		const activatedTableNames = new Set();
		const columnsByTable = {};

		columns.forEach(column => {
			const columnName = column.alias || column.name;
			const tableName = column.tableName ?? NO_TABLE_KEY;

			if (!allColumnNames.has(columnName)) {
				allColumnNames.add(columnName);
			}

			columnsByTable[tableName] ??= {};
			columnsByTable[tableName][columnName] = {
				name: column.name,
				alias: column.alias,
			};

			if (column.isActivated) {
				activatedTableNames.add(tableName);
			} else {
				deactivatedColumnNames.add(columnName);
			}
		});

		const selectStatementDtos = Object.keys(columnsByTable).map(tableName => {
			const tableColumns = columnsByTable[tableName];
			const isTableActivated = !isActivated || activatedTableNames.has(tableName);
			const activated = [];
			const deactivated = [];

			for (const columnName of allColumnNames) {
				let columnExpression;
				const column = tableColumns[columnName];

				if (column && tableName !== NO_TABLE_KEY) {
					columnExpression = wrapByBackticks(column.name);

					if (column.alias) {
						columnExpression += ` AS ${wrapByBackticks(column.alias)}`;
					}
				} else {
					columnExpression = `NULL AS ${wrapByBackticks(columnName)}`;
				}

				const isColumnDeactivated = isActivated && isTableActivated && deactivatedColumnNames.has(columnName);
				const arrayToPush = isColumnDeactivated ? deactivated : activated;
				arrayToPush.push(columnExpression);
			}

			const finalColumns =
				activated.join(',\n') + (deactivated.length ? `\n  /*, ${deactivated.join(', ')}*/` : '');

			return {
				statement: `SELECT\n${tab(finalColumns || '*')}\n${getFromStatement({ projectId, datasetName, tableName })}`,
				isActivated: isTableActivated,
			};
		});

		const activatedSelectStatements = selectStatementDtos.filter(dto => dto.isActivated).map(dto => dto.statement);
		const deactivatedSelectStatements = selectStatementDtos
			.filter(dto => !dto.isActivated)
			.map(dto => `/* UNION ALL\n${dto.statement} */`);

		return [activatedSelectStatements.join('\nUNION ALL\n'), ...deactivatedSelectStatements].join('\n');
	};

const clearEmptyStatements = statements => statements.filter(statementComponent => Boolean(statementComponent));

const prepareConstraintName = name => {
	const VALID_FULL_NAME_REGEX = /[^A-Za-z0-9_]/g;
	const VALID_FIRST_NAME_LETTER_REGEX = /^[0-9]/;
	return (name || '').replace(VALID_FULL_NAME_REGEX, '_').replace(VALID_FIRST_NAME_LETTER_REGEX, '_');
};

const getFullName = (...names) => {
	const fullName = names.filter(Boolean).join('.');
	return wrapByBackticks(fullName);
};

const getName = entity =>
	entity.compMod?.code?.new ||
	entity.code ||
	entity.compMod?.collectionName?.new ||
	entity.collectionName ||
	entity.compMod?.name?.new ||
	entity.name ||
	'';

const isObjectInDeltaModelActivated = modelObject => {
	return modelObject?.compMod?.isActivated?.new ?? modelObject?.role?.isActivated ?? modelObject?.isActivated ?? true;
};

const isParentContainerActivated = collection => {
	return (
		collection?.compMod?.bucketProperties?.isActivated ??
		collection?.role?.compMod?.bucketProperties?.isActivated ??
		true
	);
};

const isCollectionInDeltaModelActivated = collection => {
	return Boolean(isParentContainerActivated(collection) && isObjectInDeltaModelActivated(collection));
};

/**
 * @param {Object} view
 * @returns {Record<string, Object>}
 */
const getCollectionRefsDefinitionsMap = view =>
	view.compMod?.collectionData?.collectionRefsDefinitionsMap ||
	view.role?.compMod?.collectionData?.collectionRefsDefinitionsMap ||
	{};

/**
 * Resolve source table/schema/field refs for a view column.
 *
 * @param {Object} column
 * @param {Record<string, Object>} [collectionRefsDefinitionsMap]
 * @returns {Object}
 */
const getViewColumnSource = (column, collectionRefsDefinitionsMap = {}) =>
	collectionRefsDefinitionsMap[column?.refId] ||
	Object.values(collectionRefsDefinitionsMap).find(
		item => item.definitionId === column?.GUID || item.definitionId === column?.ref,
	) ||
	{};

/**
 * Shared source activation for CREATE VIEW (hydrateViewColumn) and view activation.
 * Accepts either map source `{ collection, bucket, definition }` or hydrate payload
 * `{ entityData, containerData, definition }`.
 *
 * @param {Object} [source]
 * @returns {boolean}
 */
const isViewColumnSourceActivated = (source = {}) => {
	const sourceCollection = source.collection?.[0] ?? source.entityData?.[0] ?? {};
	const sourceBucket = source.bucket?.[0] ?? source.containerData?.[0] ?? {};
	const sourceDefinition = source.definition ?? {};

	return (
		sourceCollection.isActivated !== false &&
		sourceBucket.isActivated !== false &&
		sourceDefinition.isActivated !== false
	);
};

/**
 * A view column is active only when it, its source table/schema, and its source field are active.
 *
 * @param {Object} column
 * @param {Record<string, Object>} [collectionRefsDefinitionsMap]
 * @returns {boolean}
 */
const isViewColumnActivated = (column, collectionRefsDefinitionsMap = {}) => {
	if (column?.isActivated === false) {
		return false;
	}

	return isViewColumnSourceActivated(getViewColumnSource(column, collectionRefsDefinitionsMap));
};

/**
 * Whether view DDL (CREATE VIEW, ALTER VIEW options) should stay uncommented.
 * Checks: parent container, view, and custom SELECT or at least one active view column
 * (including source collection/schema/field). Also accepts hydrated `keys` from CREATE VIEW.
 *
 * @param {Object} [view]
 * @param {Object} [options]
 * @param {boolean} [options.isActivated] Explicit view-level flag (CREATE FE third arg)
 * @param {boolean} [options.isContainerActivated] Explicit container flag
 * @param {Record<string, Object>} [options.collectionRefsDefinitionsMap] Explicit source map (CREATE FE)
 * @returns {boolean}
 */
const isViewActivated = (
	view = {},
	{ isActivated, isContainerActivated, collectionRefsDefinitionsMap: refsMap } = {},
) => {
	const containerActivated = isContainerActivated ?? isParentContainerActivated(view);
	if (containerActivated === false) {
		return false;
	}

	const viewActivated =
		isActivated ?? view.compMod?.isActivated?.new ?? view.role?.isActivated ?? view.isActivated ?? true;
	if (viewActivated === false) {
		return false;
	}

	const selectStatement = view.selectStatement ?? view.role?.selectStatement ?? '';
	if (trim(selectStatement)) {
		return true;
	}

	const collectionRefsDefinitionsMap = refsMap || getCollectionRefsDefinitionsMap(view);
	const columns = Object.values(view.properties || view.role?.properties || {});
	if (columns.length) {
		return columns.some(column => isViewColumnActivated(column, collectionRefsDefinitionsMap));
	}

	if (Array.isArray(view.keys) && view.keys.length) {
		return view.keys.some(key => key.isActivated !== false);
	}

	return true;
};

/**
 * Studio drops compMod from columns that reference a definition, so their current name is used instead.
 */
const getOldColumnName = ({ name, jsonSchema }) => jsonSchema.compMod?.oldField?.name ?? name;

module.exports = {
	isActivatedPartition,
	getTablePartitioning,
	getClusteringKey,
	getTableOptions,
	getColumnSchema,
	generateViewSelectStatement,
	getTimestamp,
	escapeQuotes,
	clearEmptyStatements,
	prepareConstraintName,
	wrapByBackticks,
	decorateType,
	getFullName,
	addParameters,
	getName,
	getDefault,
	isObjectInDeltaModelActivated,
	isParentContainerActivated,
	isCollectionInDeltaModelActivated,
	getOldColumnName,
	getCollectionRefsDefinitionsMap,
	getViewColumnSource,
	isViewColumnSourceActivated,
	isViewColumnActivated,
	isViewActivated,
};
