declare module "pg" {
  export class Pool {
    constructor(config: { connectionString: string });
    query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
    end(): Promise<void>;
  }
}

declare module "mongodb" {
  export class MongoClient {
    constructor(url: string);
    connect(): Promise<this>;
    db(name?: string): {
      collection(name: string): {
        createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
        updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<unknown>;
        findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
        find(filter: Record<string, unknown>): {
          sort(order: Record<string, number>): {
            limit(count: number): { toArray(): Promise<Array<Record<string, unknown>>> };
          };
        };
      };
    };
    close(): Promise<void>;
  }
}
