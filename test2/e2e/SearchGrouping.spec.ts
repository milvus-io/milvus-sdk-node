import { DataType, IndexType, MetricType } from '../../milvus';
import { minimalSchema } from '../fixtures/schemas';
import { expectSuccess, step, withCollection } from '../support/scenario';

describe('Search grouping E2E', () => {
  it('returns the best hit for each combination of grouping values', async () =>
    withCollection(async (client, collection_name) => {
      const schema = minimalSchema();
      await step('create, seed, and load the collection', async () => {
        expectSuccess(
          await client.createCollection({
            ...schema,
            collection_name,
            fields: [
              ...schema.fields,
              { name: 'category', data_type: DataType.VarChar, max_length: 16 },
              { name: 'brand', data_type: DataType.VarChar, max_length: 16 },
            ],
          })
        );
        expectSuccess(
          await client.insert({
            collection_name,
            data: [
              { id: 1, vector: [0, 0, 0, 0], category: 'fruit', brand: 'A' },
              { id: 2, vector: [1, 0, 0, 0], category: 'fruit', brand: 'A' },
              { id: 3, vector: [2, 0, 0, 0], category: 'fruit', brand: 'B' },
              { id: 4, vector: [3, 0, 0, 0], category: 'grain', brand: 'A' },
            ],
          })
        );
        expectSuccess(
          await client.createIndex({
            collection_name,
            field_name: 'vector',
            index_type: IndexType.FLAT,
            metric_type: MetricType.L2,
          })
        );
        expectSuccess(await client.loadCollectionSync({ collection_name }));
      });

      await step('search by the combined category and brand', async () => {
        const result = await client.search({
          collection_name,
          data: [0, 0, 0, 0],
          limit: 3,
          output_fields: ['id'],
          group_by_fields: ['category', 'brand'],
        });
        expectSuccess(result);
        expect(
          result.results.map(hit => [String(hit.id), hit.group_by_field_values])
        ).toEqual([
          ['1', { category: 'fruit', brand: 'A' }],
          ['3', { category: 'fruit', brand: 'B' }],
          ['4', { category: 'grain', brand: 'A' }],
        ]);
      });
    }));
});
