/** Minimal in-memory stand-in for the aio-lib-db calls this app makes. */
const matches = (doc, filter) => Object.entries(filter).every(([key, want]) => {
  if (key === '$or') return want.some((option) => matches(doc, option));
  if (want && typeof want === 'object') {
    if (Object.keys(want).join() !== '$lt') throw new Error('Unexpected operator reached the database');
    return doc[key] < want.$lt;
  }
  return doc[key] === want;
});

export function createFakeDb() {
  const docs = [];
  const stats = { connected: 0, closed: 0, indexes: [], filters: [] };
  const fail = new Map(); // operation name -> error thrown on every call
  const step = (name) => { if (fail.has(name)) throw fail.get(name); };
  const upsertDoc = (filter, update) => {
    const doc = { ...filter, ...update.$setOnInsert, ...update.$set };
    docs.push(doc);
    return doc;
  };
  const collection = {
    async findOneAndUpdate(filter, update, options) {
      step('findOneAndUpdate');
      const doc = docs.find((candidate) => matches(candidate, filter));
      if (!doc) { if (options.upsert) upsertDoc(filter, update); return null; }
      const before = { ...doc };
      Object.assign(doc, update.$set);
      return options.returnDocument === 'after' ? { ...doc } : before;
    },
    async updateOne(filter, update, options = {}) {
      step('updateOne');
      const doc = docs.find((candidate) => matches(candidate, filter));
      if (doc) Object.assign(doc, update.$set);
      else if (options.upsert) upsertDoc(filter, update);
      return {};
    },
    find(filter) {
      stats.filters.push(filter);
      let rows = docs.filter((doc) => matches(doc, filter));
      let fields;
      const cursor = {
        project(projection) { fields = Object.keys(projection).filter((key) => projection[key] === 1); return cursor; },
        sort(spec) {
          rows = rows.toSorted((a, b) => {
            for (const [key, direction] of Object.entries(spec)) {
              if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * direction;
            }
            return 0;
          });
          return cursor;
        },
        limit(count) { rows = rows.slice(0, count); return cursor; },
        async toArray() {
          step('find');
          return rows.map((row) => Object.fromEntries(fields.map((key) => [key, row[key]])));
        },
      };
      return cursor;
    },
    async createIndex(spec, options) { step('createIndex'); stats.indexes.push({ spec, options }); },
  };
  return {
    docs, stats, fail, collection,
    connect: async () => {
      step('connect');
      stats.connected++;
      return { collection: () => collection, close: async () => { stats.closed++; } };
    },
  };
}

export function dbError(message) {
  return Object.assign(new Error(message), { name: 'DbError' });
}
