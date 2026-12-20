const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function setup() {
    const requests = [];
    const context = {
        $: { get(url, query, reply) {
            requests.push(function(...names) {
                reply({ data: { children: names.map(name => ({ data: { name } })) } });
            });
        } }
    };
    vm.runInNewContext(fs.readFileSync(__dirname + '/../js/reddit.js', 'utf8'), context);
    const channel = new context.Reddit.Channel('funny');
    channel.onerror = () => assert.fail('Unexpected end of subreddit');
    return { channel, requests, Channel: context.Reddit.Channel };
}

test('a dashboard preview cannot hide posts from the main feed', () => {
    const { channel, requests, Channel } = setup();
    const preview = new Channel('funny');
    preview.limit = 5;
    const seen = [];
    channel.getCurrent(post => seen.push(post.name));
    requests.shift()('first');
    channel.goNext();
    channel.getCurrent(post => seen.push(post.name));
    preview.getCurrent(() => {});
    requests.pop()('second');
    requests.shift()('second');
    assert.deepEqual(seen, ['first', 'second']);
});

test('a late reply for an already loaded page cannot signal exhaustion', () => {
    const { channel, requests } = setup();
    const seen = [];
    channel.getCurrent(post => seen.push(post.name));
    channel.getCurrent(post => seen.push(post.name));
    requests.pop()('first');
    requests.shift()('first');
    assert.deepEqual(seen, ['first']);
});

test('overlap is still filtered and an empty next page signals the end', () => {
    const { channel, requests } = setup();
    const seen = [];
    channel.onnewitemavailable = post => seen.push(post.name);
    channel.downloadNextPage(() => {});
    requests.shift()('a');
    channel.downloadNextPage(() => {});
    requests.shift()('a', 'b');
    assert.deepEqual(seen, ['a', 'b']);
    let ends = 0;
    channel.onerror = () => ends++;
    channel.downloadNextPage(() => assert.fail('Unexpected page'));
    requests.shift()();
    assert.equal(ends, 1);
});
