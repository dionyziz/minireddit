const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/behavior.js'), 'utf8');

function viewer() {
    const posts = ['first', 'broken', 'last'].map(name => ({
        name, title: name, url: name + '.jpg'
    }));
    const image = {};
    const listeners = [];
    const history = [];
    let index = 0;
    const channel = {
        goNext(end) { index++; this.end = end; },
        goPrevious() { index--; },
        getCurrent(show) {
            if (index >= posts.length) return this.end();
            show(posts[index]);
        }
    };
    const context = {
        document: {body: {id: 'r_test'}},
        window: {location: {href: 'about:blank'}},
        Reddit: {Channel: function() { return channel; }},
        Dashboard: {generate() {}},
        Storage: {load() {}, isRead() { return false; }},
        getImage: url => url,
        Render: {
            next() {}, prev() {},
            post(post) { history.push(post.name); },
            end() { history.push('end'); }
        },
        $: selector => {
            assert.equal(selector, '#img');
            return {0: image, error(handler) { listeners.push(handler); }};
        }
    };
    vm.runInNewContext(source, context, {timeout: 500});
    return {
        history,
        next: context.next, prev: context.prev,
        fail() {
            // An event dispatch uses the handlers present when it began.
            const handlers = listeners.slice();
            if (image.onerror) handlers.push(image.onerror);
            handlers.forEach(handle => handle());
        }
    };
}

const forward = viewer();
forward.next();
forward.fail();
assert.deepEqual(forward.history, ['first', 'broken', 'last']);
forward.next();
assert.equal(forward.history.at(-1), 'end');

const backward = viewer();
backward.next();
backward.next();
backward.prev();
backward.fail();
assert.deepEqual(backward.history, ['first', 'broken', 'last', 'broken', 'first']);

const consecutive = viewer();
consecutive.fail();
consecutive.fail();
assert.deepEqual(consecutive.history, ['first', 'broken', 'last']);
console.log('Passed forward, genuine end, backward and consecutive image failures.');
