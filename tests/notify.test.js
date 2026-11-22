import assert from 'node:assert/strict';
import test from 'node:test';
import router from '../src/routes/api.js';

// The real-time notices are worked out from the parameters of each route. A
// write route without any of them would tell nobody, silently: it has to say
// what it is with notice(...) or quiet.
const KNOWN_PARAMS = [':projectId', ':groupId', ':taskId', ':tagId', ':groupTaskId', ':id'];

test('every write route says who has to be told', () => {
  const unmarked = [];
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const methods = Object.keys(layer.route.methods).filter((method) => !['get', 'head', 'options'].includes(method));
    if (methods.length === 0) continue;
    const marked = layer.route.stack.some((handler) => 'noticeKind' in handler.handle);
    const located = KNOWN_PARAMS.some((param) => String(layer.route.path).includes(param));
    if (!marked && !located) unmarked.push(`${methods.join(',').toUpperCase()} ${layer.route.path}`);
  }
  assert.deepEqual(unmarked, []);
});
