import { IndexType, MetricType, MilvusClient, RRFRanker } from '../../milvus';
import { minimalSchema } from '../fixtures/schemas';
import { expectSuccess, withCollection } from '../support/scenario';

const vector = [7, 0, 0, 0];

function searches(client: MilvusClient, collection_name: string) {
  const request = { collection_name, limit: 1 };
  return Promise.all([
    client.search({ ...request, data: vector }),
    client.search({ ...request, ids: [7] }),
    client.hybridSearch({
      ...request,
      data: [{ anns_field: 'vector', data: vector }],
      rerank: RRFRanker(),
    }),
  ]);
}

describe('gRPC search setup', () => {
  it('preserves the missing collection status for vector, ID and hybrid searches', () =>
    withCollection(async (client, collection_name) => {
      const { status } = await client.describeCollection({ collection_name });
      expect(status.code).toBe(100);
      for (const result of await searches(client, collection_name)) {
        expect(result).toMatchObject({
          status,
          collection_name,
          results: [],
          recalls: [],
          session_ts: -1,
        });
      }
    }));

  it('rejects iterator setup for a missing collection', () =>
    withCollection(async (client, collection_name) => {
      const { status } = await client.count({ collection_name });
      expect(status.code).toBe(100);
      await expect(
        client.searchIterator({
          collection_name,
          data: vector,
          batchSize: 1,
          limit: 1,
        })
      ).rejects.toMatchObject({ message: status.reason, code: 100, status });
    }));

  it('exhausts an empty collection and finds the inserted row after seeding', () =>
    withCollection(async (client, collection_name) => {
      const collection = { collection_name };
      expectSuccess(
        await client.createCollection({ ...minimalSchema(), ...collection })
      );
      expectSuccess(
        await client.createIndex({
          ...collection,
          field_name: 'vector',
          index_type: IndexType.FLAT,
          metric_type: MetricType.L2,
        })
      );
      expectSuccess(await client.loadCollectionSync(collection));

      const firstBatch = async () => {
        const iterator = await client.searchIterator({
          ...collection,
          data: vector,
          batchSize: 1,
          limit: 1,
        });
        return iterator[Symbol.asyncIterator]().next();
      };
      expect(await firstBatch()).toEqual({ done: true, value: null });

      expectSuccess(
        await client.insert({ ...collection, data: [{ id: 7, vector }] })
      );
      for (const result of await searches(client, collection_name)) {
        expectSuccess(result);
        expect(result.results).toMatchObject([{ id: '7' }]);
      }
      expect(await firstBatch()).toMatchObject({
        done: false,
        value: [{ id: '7' }],
      });
    }));
});
