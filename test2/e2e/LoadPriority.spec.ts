import { IndexType, MetricType } from '../../milvus';
import { minimalSchema } from '../fixtures/schemas';
import { expectSuccess, step, withCollection } from '../support/scenario';

describe('gRPC load priority', () => {
  it.each(['low', 'high'] as const)(
    'loads a collection and a partition with %s priority',
    async priority =>
      withCollection(async (client, collection_name) => {
        const collection = { collection_name };
        const partition_name = 'priority_partition';
        const partition = { ...collection, partition_names: [partition_name] };
        const vector = [1, 0, 0, 0];

        await step('create, seed, and index the collection', async () => {
          expectSuccess(
            await client.createCollection({ ...minimalSchema(), ...collection })
          );
          expectSuccess(
            await client.createPartition({ ...collection, partition_name })
          );
          expectSuccess(
            await client.insert({
              ...collection,
              partition_name,
              data: [{ id: 1, vector }],
            })
          );
          expectSuccess(
            await client.flushSync({ collection_names: [collection_name] })
          );
          expectSuccess(
            await client.createIndex({
              ...collection,
              field_name: 'vector',
              index_type: IndexType.FLAT,
              metric_type: MetricType.L2,
            })
          );
        });

        await step('load and search the collection', async () => {
          expectSuccess(
            await client.loadCollectionSync({ ...collection, priority })
          );
          const result = await client.search({
            ...collection,
            data: vector,
            limit: 1,
          });
          expectSuccess(result);
          expect(result.results.map(hit => String(hit.id))).toEqual(['1']);
          expectSuccess(await client.releaseCollection(collection));
        });

        await step('load and search the partition', async () => {
          expectSuccess(
            await client.loadPartitionsSync({ ...partition, priority })
          );
          const result = await client.search({
            ...partition,
            data: vector,
            limit: 1,
          });
          expectSuccess(result);
          expect(result.results.map(hit => String(hit.id))).toEqual(['1']);
        });
      })
  );
});
