// Run with: node --test test/feed.test.js
// All feed responses are local and deterministic; no network access.
// js/reddit.js is loaded in a VM context with a scripted jQuery mock so
// response arrival order and failures are fully under test control.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SILENT_CONSOLE = { log() {} };

function createFeed() {
    const calls = [];
    const events = [];
    const $ = {
        isArray: Array.isArray,
        get(url, params, success) {
            assert.equal(url, 'feed.php');
            const call = {
                params,
                success,
                failHandler: null,
                succeed(payload) { call.success(payload); },
                failNet() { call.failHandler(); },
            };
            calls.push(call);
            return {
                fail(cb) { call.failHandler = cb; },
            };
        },
    };
    const Render = {
        end() { events.push('end'); },
        invalid() { events.push('invalid'); },
        networkError() { events.push('networkError'); },
        stopLoading() {},
    };
    const context = { $, Render, console: SILENT_CONSOLE };
    const source = fs.readFileSync(path.join(__dirname, '../js/reddit.js'), 'utf8');
    vm.runInNewContext(source, context);
    return { Channel: context.Reddit.Channel, calls, events };
}

function page(names, after) {
    const data = { children: names.map(name => ({ data: { name } })) };
    if (typeof after !== 'undefined') {
        data.after = after;
    }
    return { data };
}

test('transient failure followed by success does not end the feed', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    let delivered = null;
    channel.getCurrent(post => { delivered = post; });

    assert.equal(calls.length, 1);
    calls[0].failNet();               // transient network failure
    assert.equal(calls.length, 2);    // retried automatically
    calls[1].succeed(page(['t3_a', 't3_b'], 't3_b'));

    assert.equal(delivered.name, 't3_a');
    assert.deepEqual(events, []);     // no end-of-feed, no network error
});

test('persistent failure shows a network error, never end of feed', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    channel.onerror = () => events.push('onerror');
    channel.getCurrent(() => {});

    calls[0].failNet();               // attempt 1
    calls[1].failNet();               // retry 1
    calls[2].failNet();               // retry 2 -> give up
    assert.equal(calls.length, 3);
    assert.deepEqual(events, ['networkError']);
});

test('genuine end of feed is reported only when the server says so', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    const got = [];
    channel.onerror = () => events.push('onerror');
    channel.getCurrent(post => got.push(post.name));

    calls[0].succeed(page(['t3_a', 't3_b'], 't3_b'));
    channel.goNext();
    channel.getCurrent(post => got.push(post.name));   // t3_b, already downloaded
    channel.goNext();
    channel.getCurrent(post => got.push(post.name));
    calls[1].succeed(page(['t3_c'], 't3_c'));
    channel.goNext();
    channel.getCurrent(post => got.push(post.name));
    // last page: reddit explicitly says there is no next cursor
    calls[2].succeed(page([], null));

    assert.deepEqual(got, ['t3_a', 't3_b', 't3_c']);
    assert.deepEqual(events, ['onerror']);
    // further navigation must not hammer the server again
    channel.goNext();
    channel.getCurrent(() => {});
    assert.equal(calls.length, 3);
});

test('overlapping requests are coalesced, not duplicated', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    // initial load in flight; user presses "Next" before it returns
    channel.getCurrent(() => {});
    channel.goNext();
    channel.getCurrent(() => {});

    assert.equal(calls.length, 1);    // duplicate request suppressed
    calls[0].succeed(page(['t3_a', 't3_b'], 't3_b'));

    // the queued caller is re-evaluated once the response lands
    assert.equal(channel.currentID, 1);
    // Array.from: channel.items lives in the VM realm, so .map() there
    // would produce a cross-realm array that deepStrictEqual rejects.
    assert.deepEqual(Array.from(channel.items, i => i.name), ['t3_a', 't3_b']);
    assert.deepEqual(events, []);     // no premature end of feed
    // and the current item is servable without another request
    let current = null;
    channel.getCurrent(post => { current = post; });
    assert.equal(current.name, 't3_b');
    assert.equal(calls.length, 1);
});

test('dashboard and viewer channels keep separate dedup state', () => {
    const { Channel, calls, events } = createFeed();
    const viewer = new Channel('funny');
    const dashboard = new Channel('funny');
    dashboard.limit = 5;
    const seen = {};
    viewer.onerror = () => events.push('viewer-ended');
    dashboard.onerror = () => events.push('dashboard-ended');

    viewer.getCurrent(post => { seen.viewer = post.name; });     // call 0
    dashboard.getCurrent(post => { seen.dashboard = post.name; });// call 1
    // responses arrive out of order: dashboard first
    calls[1].succeed(page(['t3_a', 't3_b'], 't3_b'));
    // the viewer's page contains the same items (shared subreddit)
    calls[0].succeed(page(['t3_a', 't3_b'], 't3_c'));

    assert.equal(seen.viewer, 't3_a');
    assert.equal(seen.dashboard, 't3_a');
    assert.deepEqual(events, []);     // neither channel ended prematurely
});

test('an all-duplicate page with more content advances instead of ending', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    const got = [];
    channel.onerror = () => events.push('onerror');
    channel.getCurrent(post => got.push(post.name));

    calls[0].succeed(page(['t3_a'], 't3_b'));
    channel.goNext();
    channel.getCurrent(post => got.push(post.name));
    // reddit re-ranked the feed: same items again, but a next cursor exists
    calls[1].succeed(page(['t3_a'], 't3_c'));
    // the retry must have advanced past the duplicate page
    assert.equal(calls.length, 3);
    assert.equal(calls[2].params.after, 't3_c');
    calls[2].succeed(page(['t3_c'], 't3_d'));

    assert.deepEqual(got, ['t3_a', 't3_c']);
    assert.deepEqual(events, []);
});

test('legacy responses without data.after keep the old pagination behaviour', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny');
    const got = [];
    channel.onerror = () => events.push('onerror');
    channel.getCurrent(post => got.push(post.name));

    // no `after` field at all: cursor falls back to the last item name
    calls[0].succeed(page(['t3_a']));
    assert.equal(calls[0].params.after, '');
    channel.goNext();
    channel.getCurrent(post => got.push(post.name));
    assert.equal(calls[1].params.after, 't3_a');
    // an empty page with no cursor signals the end, as before
    calls[1].succeed(page([]));

    assert.deepEqual(got, ['t3_a']);
    assert.deepEqual(events, ['onerror']);
});

test('successful pagination is unchanged', () => {
    const { Channel, calls, events } = createFeed();
    const channel = new Channel('funny+pics');
    const got = [];
    channel.onnewitemavailable = post => got.push('new:' + post.name);
    channel.getCurrent(post => got.push('view:' + post.name));

    calls[0].succeed(page(['t3_a', 't3_b'], 't3_b'));
    channel.goNext();
    channel.getCurrent(post => got.push('view:' + post.name));   // t3_b, cached
    channel.goNext();
    channel.getCurrent(post => got.push('view:' + post.name));
    calls[1].succeed(page(['t3_c'], 't3_c'));

    assert.equal(calls[0].params.r, 'funny+pics');
    assert.equal(calls[0].params.limit, 25);
    assert.equal(calls[1].params.after, 't3_b');
    assert.deepEqual(got, [
        'new:t3_a', 'new:t3_b', 'view:t3_a', 'view:t3_b',
        'new:t3_c', 'view:t3_c',
    ]);
    assert.deepEqual(events, []);
});