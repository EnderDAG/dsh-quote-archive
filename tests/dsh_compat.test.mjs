/**
 * DSH 0.3.x compatibility tests:
 *  - package.json engines.dsh & exports contract
 *  - strict dsh-tools 0.3.0 JSON Schema subset & output contract
 *  - dsh-host-webserver 0.3.0 PeerScope auth compatibility (loopback + admitted remote peer)
 *  - client.js ModuleLoader + slots (sidebar.panellist & main) + locale contract
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { apply } from '../index.js';
import { openStore } from '../lib/store.js';
import { createManageRoutes, ROUTES as MANAGE_ROUTES } from '../lib/manage.js';
import { createWebRoutes, ROUTES as WEB_ROUTES } from '../lib/webapi.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// 1. engines.dsh & exports contract
assert.equal(pkg.engines.dsh, '>=0.2.2-rc.1 <0.4.0-0');
assert.equal(pkg.exports['./cordis.patch.yml'], './cordis.patch.yml');
assert.equal(pkg.exports['./client']?.default, './client.js');
assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
assert.ok(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-renderer'));

// 2. Verify registered tool conforms to dsh-tools 0.3.0 strict schema subset
const ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'title', 'description', 'default', 'examples',
]);
function assertSubsetSchema(node, label = 'schema') {
  assert.ok(node && typeof node === 'object' && !Array.isArray(node), `${label} must be object`);
  for (const key of Object.keys(node)) {
    assert.ok(ALLOWED_SCHEMA_KEYS.has(key), `${label}.${key} is not in dsh-tools 0.3.0 schema subset`);
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) {
      assertSubsetSchema(v, `${label}.properties.${k}`);
    }
  }
  if (node.items) assertSubsetSchema(node.items, `${label}.items`);
}

let registeredTool = null;
const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-compat-'));
const dbPath = path.join(root, 'quotes.db');
const disposers = [];
apply(
  {
    tools: {
      register(def) {
        registeredTool = def;
        return () => {};
      },
    },
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
    },
    inject() {},
  },
  { dbPath, channel: { enabled: false } },
);
assert.ok(registeredTool && registeredTool.name === 'quote');
assertSubsetSchema(registeredTool.parameters, 'parameters');
assertSubsetSchema(registeredTool.output.schema, 'output.schema');
assert.equal(typeof registeredTool.output.render, 'function');
const rendered = registeredTool.output.render({ action: 'stats' }, { action: 'stats', ok: true, totals: { quotes: 0, groups: 0, speakers: 0, tags: 0 } });
assert.ok(Array.isArray(rendered) && rendered.length > 0 && rendered[0].type === 'text');
for (const d of disposers) d();

// 3. Verify dsh-host-webserver 0.3.0 PeerScope admission on webapi + manage routes
const store = openStore(dbPath, { imagesDir: path.join(root, 'images') });
const webListRoute = createWebRoutes({ getStore: () => store, getLastSync: () => null }).find((r) => r.path === WEB_ROUTES.list);
const manageApiRoute = createManageRoutes({ getStore: () => store, getConfig: () => ({}), getLastSync: () => null }).find((r) => r.path === MANAGE_ROUTES.api);

function runHandler(route, url, { remoteAddress, host, peer } = {}) {
  return new Promise((resolve) => {
    const req = {
      method: 'GET',
      url,
      headers: { host: host || '192.168.1.50:2759' },
      socket: { remoteAddress: remoteAddress || '192.168.1.20' },
      on() { return this; },
      destroy() {},
    };
    const res = {
      status: 200,
      body: '',
      writableEnded: false,
      writeHead(code) { this.status = code; },
      end(chunk) {
        if (chunk) this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        this.writableEnded = true;
        resolve(this);
      },
    };
    route.handler(req, res, peer);
  });
}

// Unauthenticated remote request still rejected (403)
const webDenied = await runHandler(webListRoute, WEB_ROUTES.list);
assert.equal(webDenied.status, 403);
const manageDenied = await runHandler(manageApiRoute, `${MANAGE_ROUTES.api}/overview`);
assert.equal(manageDenied.status, 403);

// Authenticated DSH 0.3.0 PeerScope remote request admitted (200)
const fakePeer = { id: 'peer-1', signal: new AbortController().signal };
const webAdmitted = await runHandler(webListRoute, WEB_ROUTES.list, { peer: fakePeer });
assert.equal(webAdmitted.status, 200);
const manageAdmitted = await runHandler(manageApiRoute, `${MANAGE_ROUTES.api}/overview`, { peer: fakePeer });
assert.equal(manageAdmitted.status, 200);
store.close();

// 4. Verify client.js loads cleanly into DSH 0.3.0 ModuleLoader and registers slots
const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
let loadedModule = null;
const fetchCalls = [];
const sandbox = {
  window: {
    __ModuleLoader__: {
      load(def) { loadedModule = def; },
    },
  },
  fetch(url, init) {
    fetchCalls.push({ url, init });
    return Promise.resolve({ status: 200, headers: { get: () => 'text/html' }, text: async () => '<html></html>' });
  },
  URLSearchParams,
  console,
  location: { href: 'http://127.0.0.1:2759/' },
};
vm.runInNewContext(clientSrc, sandbox);
assert.ok(loadedModule && loadedModule.id === 'dsh-quote-archive');
const modExports = loadedModule.factory((id) => {
  if (id === 'react') return { createElement: () => null, useEffect: () => {} };
  throw new Error(`unexpected require: ${id}`);
});
assert.deepEqual([...modExports.inject], ['slots', 'locale']);

const registeredSlots = [];
modExports.apply({
  effect(fn) { fn(); },
  locale: {
    register() { return () => {}; },
    bind() { return (k) => k; },
  },
  slots: {
    inject(slotName, fn) {
      fn();
      return () => {};
    },
    register(opts, comp) {
      registeredSlots.push({ opts, hasComp: typeof comp === 'function' });
      return () => {};
    },
  },
});
assert.ok(registeredSlots.some((s) => s.opts.name === 'sidebar.panellist' && s.opts.id === 'quote-archive' && s.hasComp));
assert.ok(registeredSlots.some((s) => s.opts.name === 'main' && s.opts.key === 'quote-archive' && s.hasComp));
assert.ok(fetchCalls.every((c) => c.init && c.init.credentials === 'same-origin'));

console.log('dsh_compat tests passed');
