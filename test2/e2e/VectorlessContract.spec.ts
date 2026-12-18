import { ConsistencyLevelEnum, DataType, ERROR_REASONS } from '../../milvus';
import { minimalSchema } from '../fixtures/schemas';
import { expectSuccess, withCollection } from '../support/scenario';

describe('Search on collections without vector fields', () => {
  it('preserves the server rejection and keeps scalar rows readable', () =>
    withCollection(async (client, collection_name) => {
      const target = { collection_name };
      expectSuccess(
        await client.createCollection({
          ...target,
          consistency_level: 'Strong',
          fields: [
            { name: 'id', data_type: DataType.Int64, is_primary_key: true },
            { name: 'score', data_type: DataType.Int32 },
          ],
        })
      );
      const description = await client.describeCollection(target);
      expectSuccess(description);
      expect(Object.keys(description.anns_fields)).toEqual([]);
      expectSuccess(
        await client.insert({ ...target, data: [{ id: 7, score: 42 }] })
      );
      expectSuccess(await client.loadCollectionSync(target));

      const request = { ...target, data: [1, 0], limit: 1 };
      const reason = `collection ${collection_name} has no vector field, search is not supported`;
      for (const options of [{}, { anns_field: 'missing' }]) {
        const response = await client.search({ ...request, ...options });
        expect(response.status.code).toBe(1100);
        expect(response.status.reason).toContain(reason);
        expect(response.results).toEqual([]);
      }

      // Page errors are logged and terminate iteration. Check the cause as well as exhaustion.
      const iterator = await client.searchIterator({ ...request, batchSize: 1 });
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const first = await iterator[Symbol.asyncIterator]().next();
        expect(first).toEqual({ done: true, value: null });
        expect(log).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            code: 1100,
            message: expect.stringContaining(reason),
          })
        );
      } finally {
        log.mockRestore();
      }

      const result = await client.query({
        ...target,
        filter: 'id == 7',
        output_fields: ['id', 'score'],
        consistency_level: ConsistencyLevelEnum.Strong,
      });
      expectSuccess(result);
      expect(result.data.map(row => [Number(row.id), row.score])).toEqual([
        [7, 42],
      ]);
    }));

  it('rejects an unknown field locally when a vector field exists', () =>
    withCollection(async (client, collection_name) => {
      expectSuccess(
        await client.createCollection({ ...minimalSchema(), collection_name })
      );
      await expect(
        client.search({
          collection_name,
          anns_field: 'missing',
          data: [1, 0, 0, 0],
          limit: 1,
        })
      ).rejects.toThrow(new Error(ERROR_REASONS.NO_ANNS_FEILD_FOUND_IN_SEARCH));
    }));
});
