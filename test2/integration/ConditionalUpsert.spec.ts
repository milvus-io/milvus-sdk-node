import {
  ConsistencyLevelEnum,
  DataType,
  HttpClient,
  WriteCondition,
} from '../../milvus';
import { GENERATE_NAME, IP } from '../fixtures';
import { expectSuccess } from '../support/assertions';
import { createClient } from '../support/client';

const client = createClient({ address: IP });
const http = new HttpClient({ endpoint: `http://${IP}` });

describe.each(['gRPC', 'REST'])('%s conditional upsert', transport => {
  const collection = GENERATE_NAME('conditional_upsert');
  const base = { collection_name: collection };

  beforeAll(async () => {
    expectSuccess(
      await client.createCollection({
        ...base,
        fields: [
          { name: 'id', data_type: DataType.Int64, is_primary_key: true },
          { name: 'revision', data_type: DataType.Int32 },
          { name: 'value', data_type: DataType.Int32 },
          { name: 'vector', data_type: DataType.FloatVector, dim: 2 },
        ],
      })
    );
    expectSuccess(
      await client.createIndex({
        ...base,
        field_name: 'vector',
        index_type: 'FLAT',
        metric_type: 'L2',
      })
    );
    expectSuccess(await client.loadCollectionSync(base));
  });

  afterAll(async () => {
    await client.dropCollection(base);
  });

  const write = async (
    rows: { id: number; revision: number; value: number; vector?: number[] }[],
    op: WriteCondition['op'],
    onMissing?: WriteCondition['on_missing']
  ) => {
    if (transport === 'REST') {
      const result = await http.upsert({
        collectionName: collection,
        data: rows,
        writeCondition: { field: 'revision', op, onMissing },
      });
      return {
        code: result.code,
        count: result.data?.upsertCount,
        indexes: result.data?.succIndex,
        ids: result.data?.upsertIds?.map(Number),
      };
    }
    const result = await client.upsert({
      ...base,
      data: rows,
      write_condition: { field: 'revision', op, on_missing: onMissing },
    });
    return {
      code: result.status.code,
      count: Number(result.upsert_cnt),
      indexes: result.succ_index,
      ids:
        result.IDs && 'int_id' in result.IDs
          ? result.IDs.int_id.data.map(Number)
          : [],
    };
  };

  it('reports only written rows and preserves the stored rows on skips and admission errors', async () => {
    const seed = [1, 2, 3].map(id => ({
      id,
      revision: 10,
      value: id,
      vector: [id, 0],
    }));
    expect(await write(seed, 'gt')).toEqual({
      code: 0,
      count: 3,
      indexes: [0, 1, 2],
      ids: [1, 2, 3],
    });

    const batch = [
      { id: 1, revision: 9, value: 90 },
      { id: 3, revision: 11, value: 33 },
      { id: 4, revision: 12, value: 44 },
      { id: 2, revision: 10, value: 22 },
    ];
    expect(await write(batch, 'gt', 'skip')).toEqual({
      code: 0,
      count: 1,
      indexes: [1],
      ids: [3],
    });
    expect(await write(batch, 'gt', 'skip')).toEqual({
      code: 0,
      count: 0,
      indexes: [],
      ids: [],
    });
    expect(await write(batch, 'gte', 'skip')).toEqual({
      code: 0,
      count: 2,
      indexes: [1, 3],
      ids: [3, 2],
    });
    const missing = await write(
      [{ id: 4, revision: 12, value: 44, vector: [4, 0] }],
      'gt',
      'error'
    );
    expect(missing.code).toBeGreaterThan(0);

    const result = await client.query({
      ...base,
      filter: 'id in [1,2,3,4]',
      output_fields: ['id', 'revision', 'value', 'vector'],
      consistency_level: ConsistencyLevelEnum.Strong,
    });
    expectSuccess(result);
    expect(result.data.sort((a, b) => Number(a.id) - Number(b.id))).toEqual([
      { id: '1', revision: 10, value: 1, vector: [1, 0] },
      { id: '2', revision: 10, value: 22, vector: [2, 0] },
      { id: '3', revision: 11, value: 33, vector: [3, 0] },
    ]);
  });
});
