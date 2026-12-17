// Run with node --test test/channel.test.js. All feed responses are local.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createFeed() {
    const requests = [];
    const $ = {
        get(url, params, success) {
            assert.equal(url, 'feed.php');
            requests.push((...names) => success({
                data: { children: names.map(name => ({ data: { name } })) }
            }));
        }
    };
    const context = { $ };
    const source = fs.readFileSync(path.join(__dirname, '../js/reddit.js'), 'utf8');
    vm.runInNewContext(source, context);
    return { Channel: context.Reddit.Channel, requests };
}

for (const first of ['dashboard', 'viewer']) {
    test(first + ' can finish first without exhausting the other channel', () => {
        const { Channel, requests } = createFeed();
        const viewer = new Channel('funny');
        const dashboard = new Channel('funny');
        dashboard.limit = 5;
        const seen = {};
        viewer.onerror = dashboard.onerror = () => assert.fail('unexpected end');
        viewer.getCurrent(post => { seen.viewer = post.name; });
        dashboard.getCurrent(post => { seen.dashboard = post.name; });

        const order = first === 'dashboard' ? [1, 0] : [0, 1];
        for (const i of order) requests[i]('t3_shared');
        assert.deepEqual(seen, { viewer: 't3_shared', dashboard: 't3_shared' });
    });
}

test('one channel skips duplicates within a page and across pages', () => {
    const { Channel, requests } = createFeed();
    const channel = new Channel('funny');
    const seen = [];
    channel.onnewitemavailable = post => seen.push(post.name);
    channel.getCurrent(post => assert.equal(post.name, 't3_a'));
    requests[0]('t3_a', 't3_a');
    channel.goNext();
    channel.getCurrent(post => assert.equal(post.name, 't3_b'));
    requests[1]('t3_a', 't3_b');
    assert.deepEqual(seen, ['t3_a', 't3_b']);
});

test('an empty response still signals the end once', () => {
    const { Channel, requests } = createFeed();
    const channel = new Channel('funny');
    let ends = 0;
    channel.onerror = () => { ends++; };
    channel.getCurrent(() => assert.fail('unexpected post'));
    requests[0]();
    assert.equal(ends, 1);
});
